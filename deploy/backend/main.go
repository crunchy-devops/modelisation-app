package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"math/big"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/scrypt"
)

const (
	passwordValidity = 48 * time.Hour
	anonAdminEmail   = "admin@modelisation-app.local"
)

func (s *Server) configuredAdminEmail() string {
	if env := strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))); env != "" {
		return env
	}
	if store, err := s.loadStore(); err == nil && store != nil && store.AdminEmail != "" {
		return strings.ToLower(strings.TrimSpace(store.AdminEmail))
	}
	return ""
}

var (
	validSegmentRe = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}$`)
	validFileRe    = regexp.MustCompile(`(?i)^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}\.(html|htm|css|js|png|jpg|jpeg|gif|svg|webp|ico|swf)$`)
	validCommitRe  = regexp.MustCompile(`^[a-f0-9]{7,40}$`)
	validEmailRe   = regexp.MustCompile(`^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$`)
)

type Server struct {
	parentDir  string
	currentDir string
	storeFile  string
	signingKey []byte
	mu         sync.RWMutex
	revoked    map[string]struct{}
}

type WhitelistRecord struct {
	Email             string `json:"email"`
	Role              string `json:"role"` // "admin" | "member"
	PasswordSalt      string `json:"passwordSalt"`
	PasswordHash      string `json:"passwordHash"`
	PasswordIssuedAt  string `json:"passwordIssuedAt"`
	PasswordExpiresAt string `json:"passwordExpiresAt,omitempty"`
	PasswordVersion   int    `json:"passwordVersion"`
	CreatedAt         string `json:"createdAt"`
}

type AuthStore struct {
	AdminEmail string            `json:"adminEmail"`
	Entries    []WhitelistRecord `json:"entries"`
}

type SessionPayload struct {
	Email string `json:"email"`
	Role  string `json:"role"`
	PV    int    `json:"pv"`
	Exp   int64  `json:"exp"`
	Nonce string `json:"nonce"`
}

type FileSummary struct {
	Name      string `json:"name"`
	Extension string `json:"extension"`
	SizeBytes int64  `json:"sizeBytes"`
	UpdatedAt string `json:"updatedAt"`
	IsIndex   bool   `json:"isIndex"`
}

type ArchiveManifest struct {
	ID            string        `json:"id"`
	VersionNumber int           `json:"versionNumber"`
	Label         string        `json:"label"`
	Author        string        `json:"author"`
	CreatedAt     string        `json:"createdAt"`
	FileCount     int           `json:"fileCount"`
	TotalBytes    int64         `json:"totalBytes"`
	ParentPath    string        `json:"parentPath"`
	Files         []FileSummary `json:"files"`
}

func main() {
	parentDir := os.Getenv("WORKSPACE_PARENT_DIR")
	if parentDir == "" {
		parentDir = "/data/modelisation"
	}

	signingKey := []byte(os.Getenv("SESSION_SECRET"))
	if len(signingKey) < 32 {
		signingKey = make([]byte, 32)
		if _, err := rand.Read(signingKey); err != nil {
			log.Fatalf("unable to initialize session key: %v", err)
		}
	}

	srv := &Server{
		parentDir:  filepath.Clean(parentDir),
		currentDir: filepath.Join(parentDir, "current"),
		storeFile:  filepath.Join(parentDir, ".auth", "whitelist.json"),
		signingKey: signingKey,
		revoked:    make(map[string]struct{}),
	}

	if err := srv.ensureGitRepo(); err != nil {
		log.Fatalf("unable to initialize local git repository: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	// Whitelist + 48-hour password auth routes (no SMTP)
	mux.HandleFunc("GET /api/auth/status", srv.handleAuthStatus)
	mux.HandleFunc("POST /api/auth/setup", srv.handleSetupAdmin)
	mux.HandleFunc("POST /api/auth/login", srv.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", srv.handleLogout)
	mux.HandleFunc("GET /api/auth/whitelist", srv.requireAdmin(srv.handleListWhitelist))
	mux.HandleFunc("POST /api/auth/whitelist", srv.requireAdmin(srv.handleUpsertWhitelist))
	mux.HandleFunc("DELETE /api/auth/whitelist/{email}", srv.requireAdmin(srv.handleDeleteWhitelist))

	// Workspace file routes
	mux.HandleFunc("GET /api/files", srv.handleListFiles)
	mux.HandleFunc("POST /api/files/import", srv.requireWhitelist(srv.handleImportFiles))
	mux.HandleFunc("GET /api/files/{name...}", srv.handleReadFile)
	mux.HandleFunc("PUT /api/files/{name...}", srv.requireWhitelist(srv.handleSaveFile))
	mux.HandleFunc("DELETE /api/files/{name...}", srv.requireWhitelist(srv.handleDeleteFile))
	mux.HandleFunc("POST /api/index/sync", srv.requireWhitelist(srv.handleSyncIndex))

	// Local Git history & git diff routes (no remote validation)
	mux.HandleFunc("GET /api/archives", srv.handleListArchives)
	mux.HandleFunc("POST /api/archives", srv.requireWhitelist(srv.handleCreateArchive))
	mux.HandleFunc("POST /api/archives/{id}/restore", srv.requireWhitelist(srv.handleRestoreArchive))
	mux.HandleFunc("GET /api/git/diff", srv.handleGitDiff)

	mux.HandleFunc("GET /preview", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/preview/index.html", http.StatusFound)
	})
	mux.HandleFunc("GET /current", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/preview/index.html", http.StatusFound)
	})
	mux.HandleFunc("GET /preview/{name...}", srv.handlePreview)
	mux.HandleFunc("GET /current/{name...}", srv.handlePreview)

	addr := os.Getenv("LISTEN_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	log.Printf("modelisation-app Go backend listening on %s (parent dir: %s)", addr, srv.parentDir)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func (s *Server) isValidRelPath(rel string) bool {
	cleaned := strings.Trim(strings.ReplaceAll(rel, "\\", "/"), "/")
	if cleaned == "" || strings.Contains(cleaned, "..") {
		return false
	}
	parts := strings.Split(cleaned, "/")
	if len(parts) == 0 || len(parts) > 12 {
		return false
	}
	for i := 0; i < len(parts)-1; i++ {
		if !validSegmentRe.MatchString(parts[i]) {
			return false
		}
	}
	return validFileRe.MatchString(parts[len(parts)-1])
}

func (s *Server) safeFilePath(baseDir, name string) (string, error) {
	cleaned := strings.Trim(strings.ReplaceAll(name, "\\", "/"), "/")
	if !s.isValidRelPath(cleaned) {
		return "", errors.New("chemin de fichier invalide")
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return "", err
	}
	target := filepath.Join(absBase, filepath.FromSlash(cleaned))
	if !strings.HasPrefix(target, absBase+string(filepath.Separator)) {
		return "", errors.New("accès hors répertoire refusé")
	}
	return target, nil
}

func (s *Server) runGit(args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = s.currentDir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func (s *Server) ensureGitRepo() error {
	if err := os.MkdirAll(s.currentDir, 0o750); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(s.currentDir, ".git")); os.IsNotExist(err) {
		if _, err := s.runGit("init"); err != nil {
			return err
		}
		_, _ = s.runGit("checkout", "-B", "main")
		_, _ = s.runGit("config", "user.name", "modelisation-app")
		_, _ = s.runGit("config", "user.email", "system@modelisation-app.local")
	}
	return nil
}

func (s *Server) gitCommitLocal(message, authorEmail string) (map[string]any, error) {
	if _, err := s.runGit("add", "-A"); err != nil {
		return nil, err
	}
	effectiveEmail := authorEmail
	authorName := "user"
	adminEmail := s.configuredAdminEmail()
	if (adminEmail != "" && strings.EqualFold(strings.TrimSpace(authorEmail), adminEmail)) || strings.EqualFold(strings.TrimSpace(authorEmail), anonAdminEmail) {
		effectiveEmail = anonAdminEmail
		authorName = "Administrateur"
	}
	author := fmt.Sprintf("%s <%s>", authorName, effectiveEmail)
	_, _ = s.runGit("commit", "--allow-empty", "-m", message, "--author", author)
	hashOut, _ := s.runGit("rev-parse", "--short", "HEAD")
	return map[string]any{
		"shortHash": strings.TrimSpace(hashOut),
	}, nil
}

func (s *Server) hashPassword(password string) (string, string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", "", err
	}
	dk, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 64)
	if err != nil {
		return "", "", err
	}
	return hex.EncodeToString(salt), hex.EncodeToString(dk), nil
}

func (s *Server) verifyScrypt(password, saltHex, hashHex string) bool {
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return false
	}
	expected, err := hex.DecodeString(hashHex)
	if err != nil {
		return false
	}
	dk, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 64)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(dk, expected) == 1
}

func generateTemporaryPassword(length int) (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
	out := make([]byte, length)
	max := big.NewInt(int64(len(alphabet)))
	for i := range out {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		out[i] = alphabet[n.Int64()]
	}
	return string(out), nil
}

func (s *Server) loadStore() (*AuthStore, error) {
	raw, err := os.ReadFile(s.storeFile)
	if err != nil {
		return nil, err
	}
	var store AuthStore
	if err := json.Unmarshal(raw, &store); err != nil {
		return nil, err
	}
	return &store, nil
}

func (s *Server) saveStore(store *AuthStore) error {
	if err := os.MkdirAll(filepath.Dir(s.storeFile), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.storeFile, raw, 0o600)
}

func (s *Server) signToken(rec WhitelistRecord) string {
	nonceBytes := make([]byte, 12)
	_, _ = rand.Read(nonceBytes)
	exp := time.Now().Add(passwordValidity).Unix()
	if rec.PasswordExpiresAt != "" {
		if t, err := time.Parse(time.RFC3339, rec.PasswordExpiresAt); err == nil && t.Unix() < exp {
			exp = t.Unix()
		}
	}
	payload := SessionPayload{
		Email: rec.Email,
		Role:  rec.Role,
		PV:    rec.PasswordVersion,
		Exp:   exp,
		Nonce: hex.EncodeToString(nonceBytes),
	}
	raw, _ := json.Marshal(payload)
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, s.signingKey)
	mac.Write([]byte(encoded))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return encoded + "." + sig
}

func (s *Server) verifyToken(token string) (*SessionPayload, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return nil, false
	}
	mac := hmac.New(sha256.New, s.signingKey)
	mac.Write([]byte(parts[0]))
	expectedSig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(parts[1]), []byte(expectedSig)) != 1 {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, false
	}
	var payload SessionPayload
	if err := json.Unmarshal(raw, &payload); err != nil || time.Now().Unix() > payload.Exp {
		return nil, false
	}

	s.mu.RLock()
	_, isRevoked := s.revoked[payload.Nonce]
	s.mu.RUnlock()
	if isRevoked {
		return nil, false
	}

	store, err := s.loadStore()
	if err != nil {
		return nil, false
	}
	for _, entry := range store.Entries {
		if strings.EqualFold(entry.Email, payload.Email) {
			if entry.PasswordVersion != payload.PV {
				return nil, false
			}
			if entry.PasswordExpiresAt != "" {
				if exp, err := time.Parse(time.RFC3339, entry.PasswordExpiresAt); err == nil && time.Now().After(exp) {
					return nil, false
				}
			}
			payload.Role = entry.Role
			return &payload, true
		}
	}
	return nil, false
}

func (s *Server) requireWhitelist(next func(http.ResponseWriter, *http.Request, *SessionPayload)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, "Bearer ") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Connexion par liste blanche requise"})
			return
		}
		payload, ok := s.verifyToken(strings.TrimPrefix(auth, "Bearer "))
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Session expirée ou accès révoqué"})
			return
		}
		next(w, r, payload)
	}
}

func (s *Server) requireAdmin(next func(http.ResponseWriter, *http.Request, *SessionPayload)) http.HandlerFunc {
	return s.requireWhitelist(func(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
		if session.Role != "admin" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Action réservée à l'administrateur"})
			return
		}
		next(w, r, session)
	})
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	store, err := s.loadStore()
	configured := err == nil && store != nil
	authenticated := false
	email := ""
	role := ""
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		if payload, ok := s.verifyToken(strings.TrimPrefix(auth, "Bearer ")); ok {
			authenticated = true
			email = payload.Email
			role = payload.Role
		}
	}
	count := 0
	if configured && authenticated && role == "admin" {
		for _, e := range store.Entries {
			if e.Role != "admin" {
				count++
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"configured":     configured,
		"authenticated":  authenticated,
		"email":          email,
		"role":           role,
		"whitelistCount": count,
	})
}

func (s *Server) handleSetupAdmin(w http.ResponseWriter, r *http.Request) {
	if _, err := s.loadStore(); err == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Administrateur déjà configuré"})
		return
	}
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Password) < 8 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "E-mail valide et mot de passe (8+ caractères) requis"})
		return
	}
	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	if !validEmailRe.MatchString(cleanEmail) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Adresse e-mail invalide"})
		return
	}
	if envAdmin := strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))); envAdmin != "" && cleanEmail != envAdmin {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Adresse e-mail non autorisée pour initialiser le compte administrateur"})
		return
	}
	salt, hash, err := s.hashPassword(body.Password)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Erreur interne"})
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	admin := WhitelistRecord{
		Email:            cleanEmail,
		Role:             "admin",
		PasswordSalt:     salt,
		PasswordHash:     hash,
		PasswordIssuedAt: now,
		PasswordVersion:  1,
		CreatedAt:        now,
	}
	if err := s.saveStore(&AuthStore{AdminEmail: cleanEmail, Entries: []WhitelistRecord{admin}}); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Impossible de sauvegarder le compte"})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"authenticated": true,
		"email":         admin.Email,
		"role":          admin.Role,
		"token":         s.signToken(admin),
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	store, err := s.loadStore()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Aucun administrateur configuré"})
		return
	}
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Requête invalide"})
		return
	}
	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	var found *WhitelistRecord
	for i := range store.Entries {
		if strings.EqualFold(store.Entries[i].Email, cleanEmail) {
			found = &store.Entries[i]
			break
		}
	}
	if found == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Adresse absente de la liste blanche ou mot de passe invalide"})
		return
	}
	validPass := false
	if envPass := strings.TrimSpace(os.Getenv("ADMIN_PASSWORD")); found.Role == "admin" && envPass != "" {
		validPass = subtle.ConstantTimeCompare([]byte(body.Password), []byte(envPass)) == 1
	} else {
		validPass = s.verifyScrypt(body.Password, found.PasswordSalt, found.PasswordHash)
	}
	if !validPass {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Adresse absente de la liste blanche ou mot de passe invalide"})
		return
	}
	if found.PasswordExpiresAt != "" {
		if exp, err := time.Parse(time.RFC3339, found.PasswordExpiresAt); err == nil && time.Now().After(exp) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Mot de passe expiré (validité 48h dépassée)"})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated":     true,
		"email":             found.Email,
		"role":              found.Role,
		"passwordExpiresAt": found.PasswordExpiresAt,
		"token":             s.signToken(*found),
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		if payload, ok := s.verifyToken(strings.TrimPrefix(auth, "Bearer ")); ok {
			s.mu.Lock()
			s.revoked[payload.Nonce] = struct{}{}
			s.mu.Unlock()
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListWhitelist(w http.ResponseWriter, r *http.Request, _ *SessionPayload) {
	store, err := s.loadStore()
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"entries": []any{}})
		return
	}
	now := time.Now()
	entries := make([]map[string]any, 0, len(store.Entries))
	for _, e := range store.Entries {
		if e.Role == "admin" {
			continue
		}
		expired := false
		if e.PasswordExpiresAt != "" {
			if t, err := time.Parse(time.RFC3339, e.PasswordExpiresAt); err == nil && now.After(t) {
				expired = true
			}
		}
		entries = append(entries, map[string]any{
			"email":             e.Email,
			"role":              e.Role,
			"passwordIssuedAt":  e.PasswordIssuedAt,
			"passwordExpiresAt": e.PasswordExpiresAt,
			"isExpired":         expired,
			"createdAt":         e.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *Server) handleUpsertWhitelist(w http.ResponseWriter, r *http.Request, _ *SessionPayload) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Requête invalide"})
		return
	}
	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	if !validEmailRe.MatchString(cleanEmail) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Adresse e-mail invalide"})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	store, err := s.loadStore()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Store non initialisé"})
		return
	}
	pass := strings.TrimSpace(body.Password)
	if pass == "" {
		generated, err := generateTemporaryPassword(14)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Erreur de génération"})
			return
		}
		pass = generated
	} else if len(pass) < 6 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Mot de passe trop court (6 caractères minimum)"})
		return
	}
	salt, hash, err := s.hashPassword(pass)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Erreur de hachage"})
		return
	}
	now := time.Now().UTC()
	exp := now.Add(passwordValidity).Format(time.RFC3339)
	nowStr := now.Format(time.RFC3339)

	if adminEmail := s.configuredAdminEmail(); adminEmail != "" && cleanEmail == adminEmail {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Impossible de remplacer l'administrateur principal"})
		return
	}

	updated := false
	for i := range store.Entries {
		if store.Entries[i].Email == cleanEmail {
			if store.Entries[i].Role == "admin" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Impossible de remplacer l'administrateur principal"})
				return
			}
			store.Entries[i].PasswordSalt = salt
			store.Entries[i].PasswordHash = hash
			store.Entries[i].PasswordIssuedAt = nowStr
			store.Entries[i].PasswordExpiresAt = exp
			store.Entries[i].PasswordVersion++
			updated = true
			break
		}
	}
	if !updated {
		store.Entries = append(store.Entries, WhitelistRecord{
			Email:             cleanEmail,
			Role:              "member",
			PasswordSalt:      salt,
			PasswordHash:      hash,
			PasswordIssuedAt:  nowStr,
			PasswordExpiresAt: exp,
			PasswordVersion:   1,
			CreatedAt:         nowStr,
		})
	}
	if err := s.saveStore(store); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Échec de sauvegarde"})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"entry": map[string]any{
			"email":             cleanEmail,
			"role":              "member",
			"passwordIssuedAt":  nowStr,
			"passwordExpiresAt": exp,
			"isExpired":         false,
		},
		"issuedPassword": pass,
	})
}

func (s *Server) handleDeleteWhitelist(w http.ResponseWriter, r *http.Request, _ *SessionPayload) {
	target := strings.ToLower(strings.TrimSpace(r.PathValue("email")))
	s.mu.Lock()
	defer s.mu.Unlock()
	store, err := s.loadStore()
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Store introuvable"})
		return
	}
	next := make([]WhitelistRecord, 0, len(store.Entries))
	for _, e := range store.Entries {
		if e.Email == target {
			if e.Role == "admin" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Impossible de retirer l'administrateur principal"})
				return
			}
			continue
		}
		next = append(next, e)
	}
	store.Entries = next
	_ = s.saveStore(store)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) listFiles() ([]FileSummary, error) {
	entries, err := os.ReadDir(s.currentDir)
	if err != nil {
		return nil, err
	}
	var files []FileSummary
	for _, entry := range entries {
		if entry.IsDir() || !validFileRe.MatchString(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(entry.Name())), ".")
		files = append(files, FileSummary{
			Name:      entry.Name(),
			Extension: ext,
			SizeBytes: info.Size(),
			UpdatedAt: info.ModTime().UTC().Format(time.RFC3339),
			IsIndex:   entry.Name() == "index.html",
		})
	}
	sort.Slice(files, func(i, j int) bool {
		if files[i].IsIndex != files[j].IsIndex {
			return files[i].IsIndex
		}
		return files[i].Name < files[j].Name
	})
	return files, nil
}

func (s *Server) listArchives() ([]ArchiveManifest, error) {
	out, err := s.runGit("log", "-n", "50", "--format=%H%x1f%s%x1f%ae%x1f%aI")
	if err != nil {
		return []ArchiveManifest{}, nil
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	var result []ArchiveManifest
	total := len(lines)
	adminEmail := s.configuredAdminEmail()
	for i, line := range lines {
		parts := strings.Split(line, "\x1f")
		if len(parts) < 4 || !validCommitRe.MatchString(parts[0]) {
			continue
		}
		author := strings.TrimSpace(parts[2])
		if (adminEmail != "" && strings.EqualFold(author, adminEmail)) || strings.EqualFold(author, anonAdminEmail) {
			author = "Administrateur"
		}
		result = append(result, ArchiveManifest{
			ID:            parts[0],
			VersionNumber: total - i,
			Label:         parts[1],
			Author:        author,
			CreatedAt:     parts[3],
			ParentPath:    "git · local main (" + parts[0][:7] + ")",
		})
	}
	return result, nil
}

func (s *Server) handleListFiles(w http.ResponseWriter, r *http.Request) {
	files, err := s.listFiles()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": files})
}

func (s *Server) handleReadFile(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	target, err := s.safeFilePath(s.currentDir, name)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	content, err := os.ReadFile(target)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Fichier introuvable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": name, "content": string(content)})
}

func (s *Server) handleSaveFile(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	name := r.PathValue("name")
	target, err := s.safeFilePath(s.currentDir, name)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	var body struct {
		Content string `json:"content"`
		Label   string `json:"label"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Contenu invalide"})
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if err := os.WriteFile(target, []byte(body.Content), 0o640); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	msg := strings.TrimSpace(body.Label)
	if msg == "" {
		msg = "Modification de " + name
	}
	archive, err := s.gitCommitLocal(msg, session.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": name, "archive": archive})
}

func (s *Server) handleDeleteFile(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	name := r.PathValue("name")
	if name == "index.html" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "index.html ne peut pas être supprimé"})
		return
	}
	target, err := s.safeFilePath(s.currentDir, name)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(target); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Fichier introuvable"})
		return
	}
	archive, _ := s.gitCommitLocal("Suppression de "+name, session.Email)
	writeJSON(w, http.StatusOK, map[string]any{"deleted": name, "archive": archive})
}

func (s *Server) handleImportFiles(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	r.Body = http.MaxBytesReader(w, r.Body, 150<<20)
	var body struct {
		Files []struct {
			Name     string `json:"name"`
			Content  string `json:"content"`
			Encoding string `json:"encoding"`
		} `json:"files"`
		Mode            string `json:"mode"`
		AutoSyncIndex   bool   `json:"autoSyncIndex"`
		Label           string `json:"label"`
		SkipCommit      bool   `json:"skipCommit"`
		TotalBatchCount int    `json:"totalBatchCount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Files) == 0 || len(body.Files) > 5000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Import invalide (1 à 5000 fichiers requis)"})
		return
	}

	sanitized := make(map[string][]byte, len(body.Files))
	for _, f := range body.Files {
		rel := strings.Trim(strings.ReplaceAll(strings.TrimSpace(f.Name), "\\", "/"), "/")
		if _, err := s.safeFilePath(s.currentDir, rel); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		var data []byte
		if f.Encoding == "base64" {
			decoded, err := base64.StdEncoding.DecodeString(f.Content)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Contenu base64 invalide pour " + rel})
				return
			}
			data = decoded
		} else {
			data = []byte(f.Content)
		}
		if len(data) > 10<<20 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Un fichier dépasse 10 Mo"})
			return
		}
		sanitized[rel] = data
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if body.Mode == "replace" {
		_ = filepath.WalkDir(s.currentDir, func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			rel, _ := filepath.Rel(s.currentDir, p)
			if s.isValidRelPath(filepath.ToSlash(rel)) {
				_ = os.Remove(p)
			}
			return nil
		})
	}

	for name, data := range sanitized {
		target, _ := s.safeFilePath(s.currentDir, name)
		_ = os.MkdirAll(filepath.Dir(target), 0o750)
		_ = os.WriteFile(target, data, 0o640)
	}

	if body.SkipCommit {
		writeJSON(w, http.StatusCreated, map[string]any{
			"importedCount": len(sanitized),
			"partial":       true,
		})
		return
	}

	indexTarget, _ := s.safeFilePath(s.currentDir, "index.html")
	_, indexErr := os.Stat(indexTarget)
	if body.AutoSyncIndex || os.IsNotExist(indexErr) {
		files, _ := s.listFiles()
		var links strings.Builder
		for _, f := range files {
			if f.Extension == "html" && !f.IsIndex {
				links.WriteString(fmt.Sprintf(`<li><a href="%s">%s</a></li>`, html.EscapeString(f.Name), html.EscapeString(f.Name)))
			}
		}
		doc := fmt.Sprintf(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Sommaire</title><link rel="stylesheet" href="styles.css"></head><body><main class="container"><h1>Sommaire des pages HTML</h1><ul>%s</ul></main></body></html>`, links.String())
		_ = os.WriteFile(indexTarget, []byte(doc), 0o640)
	}

	displayCount := len(sanitized)
	if body.TotalBatchCount >= displayCount && body.TotalBatchCount <= 5000 {
		displayCount = body.TotalBatchCount
	}

	msg := strings.TrimSpace(body.Label)
	if msg == "" {
		msg = fmt.Sprintf("Import de %d fichier(s)", displayCount)
	}
	archive, err := s.gitCommitLocal(msg, session.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	files, _ := s.listFiles()
	writeJSON(w, http.StatusCreated, map[string]any{
		"importedCount": displayCount,
		"archive":       archive,
		"files":         files,
	})
}

func (s *Server) handleSyncIndex(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	s.mu.Lock()
	defer s.mu.Unlock()
	files, err := s.listFiles()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	var links strings.Builder
	for _, f := range files {
		if f.Extension == "html" && !f.IsIndex {
			links.WriteString(fmt.Sprintf(`<li><a href="%s">%s</a></li>`, html.EscapeString(f.Name), html.EscapeString(f.Name)))
		}
	}
	doc := fmt.Sprintf(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Sommaire</title><link rel="stylesheet" href="styles.css"></head><body><main class="container"><h1>Sommaire des pages HTML</h1><ul>%s</ul></main></body></html>`, links.String())
	target, _ := s.safeFilePath(s.currentDir, "index.html")
	_ = os.WriteFile(target, []byte(doc), 0o640)
	archive, _ := s.gitCommitLocal("Synchronisation de index.html", session.Email)
	writeJSON(w, http.StatusOK, map[string]any{"synced": true, "archive": archive})
}

func (s *Server) handleListArchives(w http.ResponseWriter, r *http.Request) {
	archives, err := s.listArchives()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"archives": archives})
}

func (s *Server) handleCreateArchive(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	var body struct {
		Label string `json:"label"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if strings.TrimSpace(body.Label) == "" {
		body.Label = "Commit manuel"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	archive, err := s.gitCommitLocal(body.Label, session.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusCreated, archive)
}

func (s *Server) handleRestoreArchive(w http.ResponseWriter, r *http.Request, session *SessionPayload) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !validCommitRe.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Hash de commit invalide"})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.runGit("read-tree", "--reset", "-u", id); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Commit introuvable"})
		return
	}
	_, _ = s.runGit("clean", "-fd")
	archive, _ := s.gitCommitLocal("Restauration du commit "+id[:7], session.Email)
	writeJSON(w, http.StatusOK, map[string]any{"restored": id, "archive": archive})
}

func (s *Server) handleGitDiff(w http.ResponseWriter, r *http.Request) {
	from := strings.TrimSpace(r.URL.Query().Get("from"))
	to := strings.TrimSpace(r.URL.Query().Get("to"))
	mode := r.URL.Query().Get("mode")
	filePath := strings.TrimSpace(r.URL.Query().Get("file"))

	if from != "HEAD" && !validCommitRe.MatchString(from) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Commit source invalide"})
		return
	}
	if to == "" {
		to = "HEAD"
	}
	if to != "HEAD" && !validCommitRe.MatchString(to) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Commit cible invalide"})
		return
	}

	var args []string
	if mode == "commit" {
		args = []string{"show", "--no-color", "--format=", "--patch", from}
	} else {
		args = []string{"diff", "--no-color", from, to}
	}
	if filePath != "" {
		if !s.isValidRelPath(filePath) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Chemin de fichier invalide"})
			return
		}
		args = append(args, "--", filePath)
	}

	out, err := s.runGit(args...)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Impossible de calculer git diff"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"command":  "git " + strings.Join(args, " "),
		"fromRef":  from,
		"toRef":    to,
		"diffText": out,
	})
}

func (s *Server) handlePreview(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	target, err := s.safeFilePath(s.currentDir, name)
	if err != nil {
		http.Error(w, "Nom invalide", http.StatusBadRequest)
		return
	}
	data, err := os.ReadFile(target)
	if err != nil {
		http.Error(w, "Introuvable", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; frame-src 'self'; img-src 'self' data: blob: https: http:; style-src 'self' 'unsafe-inline'; object-src 'self'; base-uri 'self';")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	lower := strings.ToLower(name)
	switch {
	case strings.HasSuffix(lower, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(lower, ".js"):
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case strings.HasSuffix(lower, ".png"):
		w.Header().Set("Content-Type", "image/png")
	case strings.HasSuffix(lower, ".jpg"), strings.HasSuffix(lower, ".jpeg"):
		w.Header().Set("Content-Type", "image/jpeg")
	case strings.HasSuffix(lower, ".gif"):
		w.Header().Set("Content-Type", "image/gif")
	case strings.HasSuffix(lower, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	case strings.HasSuffix(lower, ".webp"):
		w.Header().Set("Content-Type", "image/webp")
	case strings.HasSuffix(lower, ".ico"):
		w.Header().Set("Content-Type", "image/x-icon")
	case strings.HasSuffix(lower, ".swf"):
		w.Header().Set("Content-Type", "application/x-shockwave-flash")
	default:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	}
	_, _ = w.Write(data)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
