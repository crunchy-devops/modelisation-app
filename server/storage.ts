import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type WorkspaceFileKind = 'html' | 'css' | 'image' | 'swf' | 'js' | 'pdf' | 'docx' | 'xlsx' | 'xls';

export interface WorkspaceFileSummary {
  name: string; // Relative POSIX path inside current/ (e.g. "index.html", "content/diagram.html", "images/schema.png")
  folder: string; // Relative parent folder ("" for root, "content", "images", "images/icons", etc.)
  extension: string; // Lowercase extension without dot ("html", "htm", "css", "js", "png", "swf", ...)
  kind: WorkspaceFileKind;
  isBinary: boolean;
  sizeBytes: number;
  updatedAt: string;
  isIndex: boolean;
  title?: string;
}

export interface WorkspaceFileDetail extends WorkspaceFileSummary {
  content: string; // Empty string for binary assets (served via /preview/*)
}

export interface ArchiveManifest {
  id: string;
  versionNumber: number;
  label: string;
  author: string;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  changedFiles: string[];
  parentPath: string;
  files: Array<{
    name: string;
    extension: string;
    kind: WorkspaceFileKind;
    isBinary: boolean;
    sizeBytes: number;
  }>;
}

export interface IncomingImportFile {
  name: string;
  content: string;
  encoding?: 'utf8' | 'base64';
}

// Parent directory containing both active `current/` and parent-level `archives/`
export const PARENT_DIR = path.resolve(process.cwd(), 'workspace', 'modelisation');
export const CURRENT_DIR = path.resolve(PARENT_DIR, 'current');
export const ARCHIVES_DIR = path.resolve(PARENT_DIR, 'archives');

const VALID_SEGMENT_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}$/;
const VALID_FILENAME_SEGMENT_RE =
  /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}\.(html|htm|css|js|png|jpg|jpeg|gif|svg|webp|ico|swf|pdf|docx|xlsx|xls)$/i;
const VALID_ARCHIVE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const MAX_PATH_DEPTH = 12;
const MAX_IMPORT_FILES = 5000;
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB

const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml; charset=utf-8',
  webp: 'image/webp',
  ico: 'image/x-icon',
  swf: 'application/x-shockwave-flash',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
};

export function getFileExtension(relPath: string): string {
  const idx = relPath.lastIndexOf('.');
  return idx >= 0 ? relPath.slice(idx + 1).toLowerCase() : '';
}

export function classifyFile(relPath: string): {
  extension: string;
  kind: WorkspaceFileKind;
  isBinary: boolean;
  mimeType: string;
} {
  const extension = getFileExtension(relPath);
  const mimeType = MIME_BY_EXT[extension] || 'application/octet-stream';

  if (extension === 'html' || extension === 'htm') {
    return { extension, kind: 'html', isBinary: false, mimeType };
  }
  if (extension === 'css') {
    return { extension, kind: 'css', isBinary: false, mimeType };
  }
  if (extension === 'js') {
    return { extension, kind: 'js', isBinary: false, mimeType };
  }
  if (extension === 'pdf') {
    return { extension, kind: 'pdf', isBinary: true, mimeType };
  }
  if (extension === 'docx') {
    return { extension, kind: 'docx', isBinary: true, mimeType };
  }
  if (extension === 'xlsx') {
    return { extension, kind: 'xlsx', isBinary: true, mimeType };
  }
  if (extension === 'xls') {
    return { extension, kind: 'xls', isBinary: true, mimeType };
  }
  if (extension === 'swf') {
    return { extension, kind: 'swf', isBinary: true, mimeType };
  }
  if (extension === 'svg') {
    return { extension, kind: 'image', isBinary: false, mimeType };
  }
  return { extension, kind: 'image', isBinary: true, mimeType };
}

function validateDocumentMagicBytes(extension: string, buf: Buffer, relPath: string): void {
  if (extension === 'pdf') {
    const head = buf.subarray(0, 1024).toString('latin1');
    if (!head.includes('%PDF-')) {
      throw new Error(`Le fichier ${relPath} ne possède pas une signature PDF valide (%PDF-).`);
    }
    return;
  }
  if (extension === 'docx' || extension === 'xlsx') {
    // OpenXML (.docx / .xlsx) archives must start with a ZIP signature (PK\x03\x04, PK\x05\x06, or PK\x07\x08)
    const isZipHeader =
      buf.byteLength >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
      (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08);
    if (!isZipHeader) {
      throw new Error(`Le fichier ${relPath} n’est pas une archive ${extension.toUpperCase()} (OpenXML) valide.`);
    }
    return;
  }
  if (extension === 'xls') {
    // Legacy Excel 97-2003 OLE2 Compound Document signature (D0 CF 11 E0 A1 B1 1A E1)
    const isOle2 =
      buf.byteLength >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1;
    if (!isOle2) {
      throw new Error(`Le fichier ${relPath} n’est pas un fichier Excel .xls (OLE2) valide.`);
    }
  }
}

export function normalizeRelativePath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

export function isValidFilename(relPath: string): boolean {
  const normalized = normalizeRelativePath(relPath);
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) return false;
  const segments = normalized.split('/');
  if (segments.length === 0 || segments.length > MAX_PATH_DEPTH) return false;

  for (let i = 0; i < segments.length - 1; i++) {
    if (!VALID_SEGMENT_RE.test(segments[i])) return false;
  }
  const last = segments[segments.length - 1];
  return VALID_FILENAME_SEGMENT_RE.test(last);
}

export function resolveSafeFilePath(baseDir: string, relPath: string): string {
  const normalized = normalizeRelativePath(relPath);
  if (!isValidFilename(normalized)) {
    throw new Error(
      'Chemin de fichier invalide. Extensions acceptées : .html, .htm, .css, .js, .png, .jpg, .gif, .svg, .webp, .ico, .swf, .pdf, .docx, .xlsx, .xls.'
    );
  }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, ...normalized.split('/'));
  if (!resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error('Accès en dehors du répertoire autorisé refusé.');
  }
  return resolved;
}

export function resolveSafeArchiveDir(archiveId: string): string {
  if (!VALID_ARCHIVE_ID_RE.test(archiveId)) {
    throw new Error('Identifiant d’archive invalide.');
  }
  const resolved = path.resolve(ARCHIVES_DIR, archiveId);
  if (!resolved.startsWith(ARCHIVES_DIR + path.sep)) {
    throw new Error('Accès en dehors du répertoire d’archives refusé.');
  }
  return resolved;
}

function extractHtmlTitle(content: string, fallback: string): string {
  const match = content.match(/<title[^>]*>([^<]+)<\/title>/i);
  return match ? match[1].trim() : fallback;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function encodeHrefPath(relPath: string): string {
  return normalizeRelativePath(relPath)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function walkWorkspaceFiles(baseDir: string, currentSubdir = ''): string[] {
  const dirPath = currentSubdir ? path.join(baseDir, ...currentSubdir.split('/')) : baseDir;
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    const rel = currentSubdir ? `${currentSubdir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (VALID_SEGMENT_RE.test(entry.name) && rel.split('/').length < MAX_PATH_DEPTH) {
        results.push(...walkWorkspaceFiles(baseDir, rel));
      }
    } else if (entry.isFile() && isValidFilename(rel)) {
      results.push(rel);
    }
  }
  return results;
}

function removeEmptySubdirs(baseDir: string, dir: string): void {
  if (dir === baseDir || !dir.startsWith(baseDir + path.sep)) return;
  try {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
      removeEmptySubdirs(baseDir, path.dirname(dir));
    }
  } catch {
    // Ignore cleanup errors
  }
}

function clearDirectoryContents(baseDir: string): void {
  const relFiles = walkWorkspaceFiles(baseDir);
  for (const rel of relFiles) {
    const full = resolveSafeFilePath(baseDir, rel);
    fs.unlinkSync(full);
    removeEmptySubdirs(baseDir, path.dirname(full));
  }
}

function getSeedFiles(): Record<string, string> {
  return {
    'styles.css': `/* Feuille de style principale — modelisation-app */
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --ink: #0f172a;
  --muted: #475569;
  --border: #e2e8f0;
  --accent: #1d4ed8;
  --accent-soft: #eff6ff;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: "Public Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--ink);
  line-height: 1.6;
}

.topbar {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  padding: 1rem 2rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1.5rem;
}

.brand {
  font-weight: 700;
  font-size: 1rem;
  color: var(--ink);
  text-decoration: none;
}

.nav {
  display: flex;
  flex-wrap: wrap;
  gap: 1.25rem;
}

.nav a {
  color: var(--muted);
  text-decoration: none;
  font-size: 0.9rem;
  font-weight: 500;
}

.nav a:hover,
.nav a.active {
  color: var(--accent);
}

.container {
  max-width: 980px;
  margin: 0 auto;
  padding: 2.5rem 2rem 4rem;
}

h1 {
  font-size: 2rem;
  line-height: 1.2;
  margin: 0 0 0.75rem;
  letter-spacing: -0.02em;
}

h2 {
  font-size: 1.25rem;
  margin: 2rem 0 0.75rem;
}

.lead {
  color: var(--muted);
  font-size: 1.05rem;
  max-width: 68ch;
  margin: 0 0 2rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1.25rem;
}

.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 1.5rem;
  text-decoration: none;
  color: inherit;
  transition: border-color 160ms ease, transform 160ms ease;
  display: block;
}

.card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
}

.card-meta {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.78rem;
  color: var(--muted);
  margin-bottom: 0.5rem;
}

.card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.1rem;
}

.card p {
  margin: 0;
  font-size: 0.92rem;
  color: var(--muted);
}

table {
  width: 100%;
  border-collapse: collapse;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  font-size: 0.92rem;
}

th, td {
  text-align: left;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--border);
}

th {
  background: #f1f5f9;
  font-weight: 600;
  color: var(--ink);
}

.diagram {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 1.5rem;
  margin: 1.5rem 0;
}

.footer {
  margin-top: 3rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--border);
  font-size: 0.85rem;
  color: var(--muted);
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 1rem;
}

@media (max-width: 640px) {
  .topbar {
    flex-direction: column;
    align-items: flex-start;
    padding: 1rem;
  }
  .container {
    padding: 1.5rem 1rem;
  }
}
`,
    'impression.css': `/* Feuille de style dédiée à l'impression des schémas */
@media print {
  .topbar,
  .footer {
    display: none !important;
  }

  body {
    background: #ffffff;
    color: #000000;
  }

  .card,
  .diagram,
  table {
    break-inside: avoid;
    border-color: #94a3b8;
  }
}
`,
    'architecture-systeme.html': `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Architecture Système — Modélisation</title>
    <link rel="stylesheet" href="styles.css" />
    <link rel="stylesheet" href="impression.css" />
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="index.html">modelisation-app</a>
      <nav class="nav">
        <a href="index.html">Sommaire</a>
        <a href="architecture-systeme.html" class="active">Architecture Système</a>
        <a href="modele-donnees.html">Modèle de Données</a>
        <a href="flux-securite.html">Flux Sécurité &amp; 2FA</a>
      </nav>
    </header>
    <main class="container">
      <h1>Architecture Système</h1>
      <p class="lead">
        Vue d'ensemble des composants déployés en conteneurs Docker derrière Traefik (TLS Let's Encrypt)
        et protégés par le bouncer CrowdSec.
      </p>

      <div class="diagram">
        <h2>Chaîne de traitement des requêtes</h2>
        <table>
          <thead>
            <tr>
              <th>Couche</th>
              <th>Service</th>
              <th>Rôle principal</th>
              <th>Port interne</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Edge &amp; TLS</td>
              <td>Traefik v3 + ACME</td>
              <td>Terminaison HTTPS automatique via Let's Encrypt</td>
              <td>443 / 80</td>
            </tr>
            <tr>
              <td>Défense active</td>
              <td>CrowdSec + Bouncer</td>
              <td>Analyse comportementale des logs et blocage IP</td>
              <td>8080</td>
            </tr>
            <tr>
              <td>Interface</td>
              <td>Vue.js 3 (SPA)</td>
              <td>Navigation fluide, éditeur HTML/CSS et restauration</td>
              <td>80</td>
            </tr>
            <tr>
              <td>API &amp; Stockage</td>
              <td>Backend Go 1.23</td>
              <td>Confirmation 2FA par e-mail et archivage parent</td>
              <td>8081</td>
            </tr>
          </tbody>
        </table>
      </div>

      <footer class="footer">
        <span>Répertoire actif : /workspace/modelisation/current</span>
        <a href="index.html">Retour au sommaire (index.html)</a>
      </footer>
    </main>
  </body>
</html>
`,
    'modele-donnees.html': `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Modèle de Données &amp; Archivage</title>
    <link rel="stylesheet" href="styles.css" />
    <link rel="stylesheet" href="impression.css" />
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="index.html">modelisation-app</a>
      <nav class="nav">
        <a href="index.html">Sommaire</a>
        <a href="architecture-systeme.html">Architecture Système</a>
        <a href="modele-donnees.html" class="active">Modèle de Données</a>
        <a href="flux-securite.html">Flux Sécurité &amp; 2FA</a>
      </nav>
    </header>
    <main class="container">
      <h1>Modèle de Données &amp; Historique Git Local</h1>
      <p class="lead">
        Chaque modification, création, suppression ou import déclenche un <code>git commit</code>
        local automatique, avec inspection des différences via <code>git diff</code>.
      </p>

      <table>
        <thead>
          <tr>
            <th>Répertoire</th>
            <th>Contenu</th>
            <th>Politique de versionnement</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>../current/</td>
            <td>Dépôt Git local actif (fichiers HTML, CSS, PNG et SWF, dont index.html)</td>
            <td>Version active servie aux utilisateurs</td>
          </tr>
          <tr>
            <td>../current/.git</td>
            <td>Historique local sur la branche <code>main</code></td>
            <td><code>git commit</code> automatique à chaque écriture et console <code>git diff</code></td>
          </tr>
        </tbody>
      </table>

      <footer class="footer">
        <span>Document de modélisation des données</span>
        <a href="index.html">Retour au sommaire (index.html)</a>
      </footer>
    </main>
  </body>
</html>
`,
    'flux-securite.html': `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Flux Sécurité, Liste Blanche 48h &amp; CrowdSec</title>
    <link rel="stylesheet" href="styles.css" />
    <link rel="stylesheet" href="impression.css" />
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="index.html">modelisation-app</a>
      <nav class="nav">
        <a href="index.html">Sommaire</a>
        <a href="architecture-systeme.html">Architecture Système</a>
        <a href="modele-donnees.html">Modèle de Données</a>
        <a href="flux-securite.html" class="active">Flux Sécurité</a>
      </nav>
    </header>
    <main class="container">
      <h1>Flux Sécurité, Liste Blanche 48h &amp; CrowdSec</h1>
      <p class="lead">
        L'accès aux opérations d'écriture et de restauration repose sur une liste blanche d'adresses e-mail
        gérée par l'administrateur, avec des mots de passe temporaires valides 48 heures, couplée à CrowdSec.
      </p>

      <div class="grid">
        <div class="card">
          <div class="card-meta">Étape 01 · Liste blanche</div>
          <h3>Adresses e-mail autorisées</h3>
          <p>Seules les adresses explicitement ajoutées par l'administrateur dans la liste blanche peuvent se connecter.</p>
        </div>
        <div class="card">
          <div class="card-meta">Étape 02 · Validité 48h</div>
          <h3>Mots de passe temporaires hachés</h3>
          <p>Chaque mot de passe est haché avec scrypt et expire automatiquement au bout de 48 heures.</p>
        </div>
        <div class="card">
          <div class="card-meta">Étape 03 · Périmètre</div>
          <h3>CrowdSec &amp; Let's Encrypt</h3>
          <p>Certificats TLS renouvelés automatiquement et filtrage en amont des tentatives de force brute.</p>
        </div>
      </div>

      <footer class="footer">
        <span>Spécification de sécurité applicative</span>
        <a href="index.html">Retour au sommaire (index.html)</a>
      </footer>
    </main>
  </body>
</html>
`,
  };
}

export function buildGeneratedIndexHtml(files: WorkspaceFileSummary[]): string {
  const htmlPages = files.filter((f) => f.kind === 'html' && !f.isIndex);
  const cssFiles = files.filter((f) => f.kind === 'css');
  const docFiles = files.filter(
    (f) => f.kind === 'pdf' || f.kind === 'docx' || f.kind === 'xlsx' || f.kind === 'xls'
  );
  const mediaFiles = files.filter((f) => f.kind === 'image' || f.kind === 'swf');

  const navLinks = htmlPages
    .slice(0, 12)
    .map((f) => `        <a href="${encodeHrefPath(f.name)}">${escapeHtml(f.title || f.name)}</a>`)
    .join('\n');

  const cards = htmlPages
    .map(
      (f) => `        <a class="card" href="${encodeHrefPath(f.name)}">
          <div class="card-meta">${escapeHtml(f.name)} · ${(f.sizeBytes / 1024).toFixed(1)} Ko</div>
          <h3>${escapeHtml(f.title || f.name)}</h3>
          <p>Ouvrir cette page HTML directement depuis l'index de navigation du répertoire.</p>
        </a>`
    )
    .join('\n');

  const cssList = cssFiles
    .map((f) => `<li><code>${escapeHtml(f.name)}</code> (${(f.sizeBytes / 1024).toFixed(1)} Ko)</li>`)
    .join('\n          ');

  const docList = docFiles
    .map(
      (f) =>
        `<li><a href="${encodeHrefPath(f.name)}"><code>${escapeHtml(f.name)}</code></a> (${f.extension.toUpperCase()} · ${(f.sizeBytes / 1024).toFixed(1)} Ko)</li>`
    )
    .join('\n          ');

  const mediaList = mediaFiles
    .map(
      (f) =>
        `<li><a href="${encodeHrefPath(f.name)}"><code>${escapeHtml(f.name)}</code></a> (${f.extension.toUpperCase()} · ${(f.sizeBytes / 1024).toFixed(1)} Ko)</li>`
    )
    .join('\n          ');

  const styleLinks = cssFiles
    .map((f) => `    <link rel="stylesheet" href="${encodeHrefPath(f.name)}" />`)
    .join('\n');

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Sommaire — modelisation-app</title>
${styleLinks || '    <link rel="stylesheet" href="styles.css" />'}
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="index.html">modelisation-app</a>
      <nav class="nav">
        <a href="index.html" class="active">Sommaire</a>
${navLinks}
      </nav>
    </header>
    <main class="container">
      <h1>Répertoire de Modélisation</h1>
      <p class="lead">
        Ce fichier <code>index.html</code> centralise la navigation entre toutes les pages HTML du répertoire et de ses sous-dossiers.
      </p>

      <section>
        <h2>Pages HTML disponibles (${htmlPages.length})</h2>
        <div class="grid">
${cards || '          <p>Aucune page HTML secondaire dans le répertoire pour le moment.</p>'}
        </div>
      </section>

      <section style="margin-top: 2.5rem;">
        <h2>Feuilles de style CSS (${cssFiles.length})</h2>
        <ul>
          ${cssList || '<li>Aucune feuille CSS détectée.</li>'}
        </ul>
      </section>

      ${
        docFiles.length > 0
          ? `<section style="margin-top: 2rem;">
        <h2>Documents PDF / Word / Excel (${docFiles.length})</h2>
        <ul>
          ${docList}
        </ul>
      </section>`
          : ''
      }

      ${
        mediaFiles.length > 0
          ? `<section style="margin-top: 2rem;">
        <h2>Ressources PNG / SWF / Médias (${mediaFiles.length})</h2>
        <ul>
          ${mediaList}
        </ul>
      </section>`
          : ''
      }

      <footer class="footer">
        <span>Index synchronisé automatiquement par modelisation-app</span>
        <span>${htmlPages.length + 1} HTML · ${cssFiles.length} CSS · ${docFiles.length} docs · ${mediaFiles.length} médias</span>
      </footer>
    </main>
  </body>
</html>
`;
}

export function initializeWorkspace(): void {
  fs.mkdirSync(CURRENT_DIR, { recursive: true });

  const existing = walkWorkspaceFiles(CURRENT_DIR);
  if (existing.length === 0) {
    const seeds = getSeedFiles();
    for (const [name, content] of Object.entries(seeds)) {
      const target = resolveSafeFilePath(CURRENT_DIR, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }
  }

  const indexPath = resolveSafeFilePath(CURRENT_DIR, 'index.html');
  if (!fs.existsSync(indexPath)) {
    const list = listCurrentFiles();
    const indexHtml = buildGeneratedIndexHtml(list);
    fs.writeFileSync(indexPath, indexHtml, 'utf8');
  }
}

export function listCurrentFiles(): WorkspaceFileSummary[] {
  fs.mkdirSync(CURRENT_DIR, { recursive: true });
  const relPaths = walkWorkspaceFiles(CURRENT_DIR);
  const files: WorkspaceFileSummary[] = [];

  for (const rel of relPaths) {
    const fullPath = resolveSafeFilePath(CURRENT_DIR, rel);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;

    const info = classifyFile(rel);
    const lastSlash = rel.lastIndexOf('/');
    const folder = lastSlash >= 0 ? rel.slice(0, lastSlash) : '';
    let title: string | undefined;
    if (info.kind === 'html') {
      const content = fs.readFileSync(fullPath, 'utf8');
      title = extractHtmlTitle(content, rel);
    }

    files.push({
      name: rel,
      folder,
      extension: info.extension,
      kind: info.kind,
      isBinary: info.isBinary,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      isIndex: rel === 'index.html',
      title,
    });
  }

  return files.sort((a, b) => {
    if (a.isIndex) return -1;
    if (b.isIndex) return 1;
    if (a.folder !== b.folder) {
      if (a.folder === '') return -1;
      if (b.folder === '') return 1;
      return a.folder.localeCompare(b.folder);
    }
    if (a.kind !== b.kind) {
      const order: Record<WorkspaceFileKind, number> = {
        html: 0,
        css: 1,
        js: 2,
        pdf: 3,
        docx: 4,
        xlsx: 5,
        xls: 6,
        image: 7,
        swf: 8,
      };
      return order[a.kind] - order[b.kind];
    }
    return a.name.localeCompare(b.name);
  });
}

export function readCurrentFile(relPath: string): WorkspaceFileDetail {
  const normalized = normalizeRelativePath(relPath);
  const fullPath = resolveSafeFilePath(CURRENT_DIR, normalized);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Fichier introuvable : ${normalized}`);
  }
  const stat = fs.statSync(fullPath);
  const info = classifyFile(normalized);
  const lastSlash = normalized.lastIndexOf('/');
  const content = info.isBinary ? '' : fs.readFileSync(fullPath, 'utf8');

  return {
    name: normalized,
    folder: lastSlash >= 0 ? normalized.slice(0, lastSlash) : '',
    extension: info.extension,
    kind: info.kind,
    isBinary: info.isBinary,
    sizeBytes: stat.size,
    updatedAt: stat.mtime.toISOString(),
    isIndex: normalized === 'index.html',
    title: info.kind === 'html' ? extractHtmlTitle(content, normalized) : undefined,
    content,
  };
}

export function writeCurrentFile(
  relPath: string,
  content: string
): { file: WorkspaceFileDetail; existed: boolean } {
  const normalized = normalizeRelativePath(relPath);
  const info = classifyFile(normalized);
  if (info.isBinary) {
    throw new Error('Les fichiers binaires (PNG, SWF, PDF, DOCX, XLSX) doivent être mis à jour via l’import de fichiers.');
  }

  const fullPath = resolveSafeFilePath(CURRENT_DIR, normalized);
  const existed = fs.existsSync(fullPath);

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return {
    file: readCurrentFile(normalized),
    existed,
  };
}

export function deleteCurrentFile(relPath: string): { deletedName: string } {
  const normalized = normalizeRelativePath(relPath);
  if (normalized === 'index.html') {
    throw new Error('Le fichier index.html ne peut pas être supprimé car il assure la navigation principale.');
  }
  const fullPath = resolveSafeFilePath(CURRENT_DIR, normalized);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Fichier introuvable : ${normalized}`);
  }

  fs.unlinkSync(fullPath);
  removeEmptySubdirs(CURRENT_DIR, path.dirname(fullPath));
  return { deletedName: normalized };
}

export function syncIndexFile(): { file: WorkspaceFileDetail } {
  const files = listCurrentFiles();
  const nextHtml = buildGeneratedIndexHtml(files);
  const { file } = writeCurrentFile('index.html', nextHtml);
  return { file };
}

export function importFilesBatch(params: {
  files: IncomingImportFile[];
  mode: 'merge' | 'replace';
  autoSyncIndex: boolean;
  skipAutoIndex?: boolean;
}): {
  importedCount: number;
  importedNames: string[];
  files: WorkspaceFileSummary[];
} {
  const { files: incoming, mode, autoSyncIndex, skipAutoIndex = false } = params;

  if (!Array.isArray(incoming) || incoming.length === 0) {
    throw new Error('Aucun fichier valide fourni.');
  }
  if (incoming.length > MAX_IMPORT_FILES) {
    throw new Error(`Import limité à ${MAX_IMPORT_FILES} fichiers par opération.`);
  }

  const prepared = new Map<string, Buffer>();
  for (const item of incoming) {
    if (!item || typeof item.name !== 'string' || typeof item.content !== 'string') {
      throw new Error('Format de fichier importé invalide.');
    }
    const normalized = normalizeRelativePath(item.name.trim());
    resolveSafeFilePath(CURRENT_DIR, normalized);
    const info = classifyFile(normalized);

    const buf =
      item.encoding === 'base64' || info.isBinary
        ? Buffer.from(item.content, 'base64')
        : Buffer.from(item.content, 'utf8');

    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`Le fichier ${normalized} dépasse la taille maximale autorisée (25 Mo).`);
    }
    validateDocumentMagicBytes(info.extension, buf, normalized);
    prepared.set(normalized, buf);
  }

  const importedNames = Array.from(prepared.keys());

  if (mode === 'replace') {
    clearDirectoryContents(CURRENT_DIR);
  }

  for (const [relPath, buf] of prepared.entries()) {
    const target = resolveSafeFilePath(CURRENT_DIR, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf);
  }

  if (!skipAutoIndex) {
    const indexPath = resolveSafeFilePath(CURRENT_DIR, 'index.html');
    const hasIndex = fs.existsSync(indexPath);
    if (autoSyncIndex || !hasIndex) {
      const currentList = listCurrentFiles();
      const generatedIndex = buildGeneratedIndexHtml(currentList);
      fs.writeFileSync(indexPath, generatedIndex, 'utf8');
    }
  }

  return {
    importedCount: importedNames.length,
    importedNames,
    files: skipAutoIndex ? [] : listCurrentFiles(),
  };
}

export function listArchives(): ArchiveManifest[] {
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const dirs = fs.readdirSync(ARCHIVES_DIR);
  const manifests: ArchiveManifest[] = [];

  for (const dirName of dirs) {
    if (!VALID_ARCHIVE_ID_RE.test(dirName)) continue;
    const archivePath = resolveSafeArchiveDir(dirName);
    const manifestPath = path.join(archivePath, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ArchiveManifest;
      manifests.push(parsed);
    } catch {
      // Ignore malformed archive directories
    }
  }

  return manifests.sort((a, b) => b.versionNumber - a.versionNumber);
}

export function createArchiveSnapshot(label: string, author: string, changedFiles: string[] = []): ArchiveManifest {
  fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  const existing = listArchives();
  const nextNumber = existing.length > 0 ? existing[0].versionNumber + 1 : 1;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const shortHash = crypto.randomBytes(3).toString('hex');
  const id = `v${String(nextNumber).padStart(3, '0')}_${stamp}_${shortHash}`;
  const archiveDir = resolveSafeArchiveDir(id);
  const filesDir = path.join(archiveDir, 'files');

  fs.mkdirSync(filesDir, { recursive: true });

  const currentFiles = listCurrentFiles();
  let totalBytes = 0;
  const archivedEntries: ArchiveManifest['files'] = [];

  for (const item of currentFiles) {
    const src = resolveSafeFilePath(CURRENT_DIR, item.name);
    const dst = resolveSafeFilePath(filesDir, item.name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    totalBytes += item.sizeBytes;
    archivedEntries.push({
      name: item.name,
      extension: item.extension,
      kind: item.kind,
      isBinary: item.isBinary,
      sizeBytes: item.sizeBytes,
    });
  }

  const manifest: ArchiveManifest = {
    id,
    versionNumber: nextNumber,
    label: label.trim() || `Version v${nextNumber}`,
    author,
    createdAt: new Date().toISOString(),
    fileCount: archivedEntries.length,
    totalBytes,
    changedFiles,
    parentPath: `../archives/${id}`,
    files: archivedEntries,
  };

  fs.writeFileSync(path.join(archiveDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

export function readArchiveFile(archiveId: string, relPath: string): {
  name: string;
  isBinary: boolean;
  extension: string;
  sizeBytes: number;
  content: string;
} {
  const normalized = normalizeRelativePath(relPath);
  const archiveDir = resolveSafeArchiveDir(archiveId);
  const filesDir = path.join(archiveDir, 'files');
  const targetPath = resolveSafeFilePath(filesDir, normalized);
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Fichier ${normalized} absent de l'archive ${archiveId}.`);
  }
  const stat = fs.statSync(targetPath);
  const info = classifyFile(normalized);
  return {
    name: normalized,
    isBinary: info.isBinary,
    extension: info.extension,
    sizeBytes: stat.size,
    content: info.isBinary
      ? `[Fichier binaire .${info.extension.toUpperCase()} — ${(stat.size / 1024).toFixed(1)} Ko]`
      : fs.readFileSync(targetPath, 'utf8'),
  };
}

export function restoreArchiveSnapshot(archiveId: string, author: string): {
  restoredFrom: ArchiveManifest;
  safetyBackup: ArchiveManifest;
  files: WorkspaceFileSummary[];
} {
  const archiveDir = resolveSafeArchiveDir(archiveId);
  const manifestPath = path.join(archiveDir, 'manifest.json');
  const filesDir = path.join(archiveDir, 'files');

  if (!fs.existsSync(manifestPath) || !fs.existsSync(filesDir)) {
    throw new Error(`Archive introuvable : ${archiveId}`);
  }

  const restoredFrom = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ArchiveManifest;

  const safetyBackup = createArchiveSnapshot(
    `Sauvegarde auto avant restauration de v${restoredFrom.versionNumber}`,
    author,
    restoredFrom.files.map((f) => f.name)
  );

  clearDirectoryContents(CURRENT_DIR);

  const archivedRelPaths = walkWorkspaceFiles(filesDir);
  for (const rel of archivedRelPaths) {
    const src = resolveSafeFilePath(filesDir, rel);
    const dst = resolveSafeFilePath(CURRENT_DIR, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  return {
    restoredFrom,
    safetyBackup,
    files: listCurrentFiles(),
  };
}
