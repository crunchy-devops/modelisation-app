# Guide d'installation sur une VM GCP AlmaLinux 10 avec Docker Compose, ngrok (HTTPS) et CrowdSec

Ce guide explique comment dimensionner, créer et déployer **modelisation-app** (navigateur multi-panneaux, import jusqu'à 5 000 fichiers, historique Git local, authentification **2FA TOTP** avec invitations à usage unique, rotation mensuelle des mots de passe tous les 30 jours et base SQLite3 avec sauvegardes quotidiennes) sur une VM **AlmaLinux 10** dans **Google Compute Engine (GCP)** à l'aide de **`docker-compose.yml`** (application + tunnel HTTPS **ngrok**) et **CrowdSec**.

> **Avantages :** aucun port entrant HTTP/HTTPS (80/443/3000) à ouvrir sur le pare-feu GCP, aucune IP publique statique à réserver, aucune installation manuelle de Node.js sur l'hôte — tout tourne dans des conteneurs isolés avec persistance sur `./workspace`.

---

## 1. Quelle taille de VM GCP choisir ?

| Profil d'usage | Type de machine GCP | vCPU | RAM | Disque (`pd-balanced`) | Coût estimé (Europe) |
| --- | --- | --- | --- | --- | --- |
| **Test / Petite équipe** (< 15 utilisateurs, imports < 1 000 fichiers) | `e2-small` (+ 2 Go swap) | 2 partagés | 2 Go | 25 Go | ~15 – 19 €/mois |
| **Recommandé (Production standard)** (15 – 50 utilisateurs, imports jusqu'à 5 000 fichiers, Docker + Git + SQLite3 + CrowdSec) | **`e2-medium`** | **2 partagés** | **4 Go** | **40 Go** | **~28 – 35 €/mois** |
| **Confort / Intensif** (imports massifs fréquents, gros historique Git) | `e2-standard-2` | 2 dédiés | 8 Go | 50 à 100 Go | ~55 – 65 €/mois |

- **Choix conseillé : `e2-medium` (2 vCPU, 4 Go RAM, disque `pd-balanced` de 40 Go, AlmaLinux 10)**.
- Les 4 Go de RAM assurent un `docker compose build` fluide et des imports volumineux sans saturation mémoire ; les 40 Go couvrent les images Docker, `workspace/modelisation/current/.git`, la base SQLite3 et les **30 jours de sauvegardes quotidiennes**.

---

## 2. Création de la VM AlmaLinux 10 sur GCP

Depuis votre poste (avec `gcloud`) ou **Cloud Shell** :

```bash
# Optionnel : vérifier la famille d'image AlmaLinux 10 disponible
gcloud compute images list --project=almalinux-cloud --filter="name~almalinux-10"

# Création de la VM (aucun port entrant 80/443 requis grâce à ngrok)
gcloud compute instances create modelisation-vm \
  --zone=europe-west9-a \
  --machine-type=e2-medium \
  --image-family=almalinux-10 \
  --image-project=almalinux-cloud \
  --boot-disk-size=40GB \
  --boot-disk-type=pd-balanced
```

---

## 3. Préparation d'AlmaLinux 10 (Docker Engine & Docker Compose)

Connectez-vous en SSH à la VM :

```bash
gcloud compute ssh modelisation-vm --zone=europe-west9-a
```

Installez **Docker Engine** et le plugin **Docker Compose** (ainsi que `git`, `rsync`, `cronie` et `openssl`) :

```bash
sudo dnf update -y
sudo dnf install -y dnf-plugins-core git curl rsync openssl cronie

# Dépôt officiel Docker CE (compatible RHEL / AlmaLinux)
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Activer Docker et crond au démarrage
sudo systemctl enable --now docker crond

# Autoriser votre utilisateur courant à exécuter docker (reconnectez-vous SSH si nécessaire)
sudo usermod -aG docker "$USER"

# Vérifier les versions
docker --version
docker compose version
```

---

## 4. Déploiement avec `docker-compose.yml`

### 4.1 Transférer le code source sur la VM

Depuis votre poste local :

```bash
gcloud compute scp --recurse --zone=europe-west9-a \
  ./modelisation-app/* modelisation-vm:/tmp/modelisation-src/
```

Puis sur la VM :

```bash
sudo mkdir -p /opt/modelisation-app
sudo rsync -av --exclude node_modules --exclude dist /tmp/modelisation-src/ /opt/modelisation-app/
sudo rm -rf /tmp/modelisation-src
sudo chown -R "$USER:$USER" /opt/modelisation-app
cd /opt/modelisation-app
```

### 4.2 Préparer le répertoire persistant `workspace`

L'entrypoint Docker (`docker-entrypoint.sh`) ajuste automatiquement les permissions du volume monté `/app/workspace` pour l'utilisateur non-privilégié `node` (UID/GID `1000`) au démarrage du conteneur. Par bonne pratique, créez le dossier sur l'hôte avant le premier lancement :

```bash
mkdir -p /opt/modelisation-app/workspace
sudo chown -R 1000:1000 /opt/modelisation-app/workspace
```

### 4.3 Créer le fichier `.env`

Récupérez votre **Authtoken** et votre **Static Domain** depuis https://dashboard.ngrok.com (section **Domains**, ex. `votre-app.ngrok-free.app`), puis générez `/opt/modelisation-app/.env` :

```bash
SESSION_KEY=$(openssl rand -hex 32)

cat <<EOF > /opt/modelisation-app/.env
SESSION_SECRET=${SESSION_KEY}
ADMIN_EMAIL=votre-email-admin@domaine.fr
ADMIN_PASSWORD=CHANGEZ_CE_MOT_DE_PASSE_FORT_123
PASSWORD_ROTATION_DAYS=30
NGROK_AUTHTOKEN=COLLEZ_VOTRE_NGROK_AUTHTOKEN_ICI
NGROK_DOMAIN=votre-app.ngrok-free.app
EOF

chmod 600 /opt/modelisation-app/.env
```

> **Important :**
> - `ADMIN_EMAIL` reste strictement côté serveur et n'est jamais exposé aux visiteurs non connectés.
> - `ADMIN_PASSWORD` doit contenir au moins **8 caractères avec au moins une lettre et un chiffre**.
> - `PASSWORD_ROTATION_DAYS=30` active la rotation mensuelle obligatoire du mot de passe (modifiable entre `1` et `365` jours).

### 4.4 Lancer les conteneurs (`modelisation-app` + `ngrok`)

```bash
cd /opt/modelisation-app
docker compose up -d --build
```

Le fichier `docker-compose.yml` démarre automatiquement :
1. **`modelisation-app`** (Node.js 22 + Express + React buildé + Git + SQLite3, exposé uniquement sur le réseau interne Docker `modelisation-net` — aucun port hôte `3000` n'est lié — avec volume `./workspace:/app/workspace:Z` compatible SELinux),
2. **`ngrok`** (attend que le healthcheck interne de `modelisation-app` passe au vert, puis ouvre le tunnel HTTPS permanent vers `http://modelisation-app:3000` sur `https://${NGROK_DOMAIN}`).

### 4.5 Vérifier le démarrage

```bash
# État des conteneurs (healthy / running)
docker compose ps

# Vérification interne dans le conteneur
docker compose exec modelisation-app node -e "fetch('http://127.0.0.1:3000/api/auth/status').then(r=>r.text()).then(console.log)"
docker compose exec modelisation-app node -e "fetch('http://127.0.0.1:3000/api/comments/backups').then(r=>r.text()).then(console.log)"

# Vérification HTTPS publique via ngrok
curl -fsS "https://$(grep '^NGROK_DOMAIN=' .env | cut -d= -f2)/api/auth/status"
```

---

## 5. Premier accès Administrateur (installation from scratch), 2FA et invitations

Lors d'une installation vierge (base SQLite3 neuve dans `workspace/.db/comments.sqlite3`), il existe **deux méthodes** pour prendre la main côté administrateur :

### Option A — Recommandée : pré-provisioning automatique via `.env`
1. Renseignez **`ADMIN_EMAIL`** et **`ADMIN_PASSWORD`** dans `/opt/modelisation-app/.env` avant de lancer `docker compose up -d`.
2. Au démarrage, le serveur crée automatiquement le compte administrateur dans SQLite3 avec le rôle `admin`.
3. Ouvrez `https://<votre-domaine>` dans votre navigateur et connectez-vous directement avec `ADMIN_EMAIL` et `ADMIN_PASSWORD`.
4. Vous arrivez immédiatement sur l'interface administrateur avec accès complet aux onglets **Importer**, **Accès**, **Historique** et à l'édition.

### Option B — Initialisation interactive depuis l'écran de premier lancement
1. Renseignez **`ADMIN_EMAIL`** dans `.env` mais laissez **`ADMIN_PASSWORD=` vide**.
2. Au premier accès dans le navigateur, l'application détecte qu'aucun administrateur n'est encore enregistré (`configured: false`) et affiche l'écran d'initialisation administrateur.
3. Saisissez **exactement** l'adresse définie dans `ADMIN_EMAIL` et choisissez votre mot de passe initial (8+ caractères, lettre + chiffre) : le compte est créé et votre session administrateur est ouverte.

> **Remarque :** si `ADMIN_EMAIL` n'est pas défini dans `.env`, l'adresse autorisée par défaut pour cette initialisation unique est `hmeftah@system-dev.io`. En production, définissez toujours explicitement votre propre `ADMIN_EMAIL` dans `.env`.

### Étapes immédiates après votre première connexion administrateur
1. **Activer la 2FA TOTP sur le compte administrateur** :
   - Ouvrez l'onglet **Accès**.
   - Sur la ligne **Administrateur**, cliquez sur **Activer 2FA**.
   - Scannez le QR code (Google Authenticator, Microsoft Authenticator, Authy ou 1Password), validez avec le code à 6 chiffres et **conservez précieusement vos 6 codes de secours**.
2. **Inviter des collaborateurs (enrôlement 2FA autonome)** :
   - Dans l'onglet **Accès**, saisissez l'adresse e-mail professionnelle d'un collaborateur puis cliquez sur **Créer une invitation 2FA**.
   - Cliquez sur **Copier le lien** ou **Copier l'invitation** pour transmettre le code d'invitation à usage unique (valide **7 jours**, affiché une seule fois).
   - Le collaborateur ouvre le lien, choisit son mot de passe personnel, scanne son QR code 2FA et valide son code à 6 chiffres. Le code d'invitation est alors définitivement détruit.
   - En cas d'expiration, de perte ou de changement de téléphone, utilisez **Nouveau lien 2FA** ou **Réinitialiser 2FA** sur sa ligne.
3. **Importer votre première modélisation Visual Paradigm** :
   - Ouvrez l'onglet **Importer**, sélectionnez votre dossier ou archive ZIP exportée de Visual Paradigm (avec `index.html`), puis lancez l'import.

### Rotation mensuelle des mots de passe & récupération admin
- Tous les comptes (administrateur et membres) doivent renouveler leur mot de passe tous les **30 jours** (`PASSWORD_ROTATION_DAYS`), sans réutiliser les 5 derniers mots de passe.
- Lorsque vous renouvelez le mot de passe administrateur depuis l'application, il est **conservé après redémarrage du conteneur** (l'ancien `ADMIN_PASSWORD` dans `.env` n'écrase pas votre nouveau mot de passe).
- **En cas de perte du mot de passe administrateur** : modifiez `ADMIN_PASSWORD` avec une nouvelle valeur dans `/opt/modelisation-app/.env` puis exécutez `docker compose up -d` — le serveur détecte le changement dans `.env`, met à jour le mot de passe administrateur et révoque les anciennes sessions.

---

## 6. Sécurité réseau (`firewalld` + SELinux + CrowdSec)

Sur AlmaLinux 10, conservez **SELinux en mode `Enforcing`** (géré automatiquement par le drapeau `:Z` dans `docker-compose.yml`) et vérifiez que `firewalld` n'autorise que **SSH** (aucun port 80, 443 ou 3000 ouvert en entrée grâce à ngrok) :

```bash
# Installer firewalld (absent sur certaines images cloud minimales d'AlmaLinux 10)
sudo dnf install -y firewalld
sudo systemctl enable --now firewalld

# Garantir l'accès SSH, retirer cockpit et recharger
sudo firewall-cmd --permanent --add-service=ssh
sudo firewall-cmd --permanent --remove-service=cockpit 2>/dev/null || true
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
getenforce

# Recharger Docker après l'activation initiale de firewalld pour restaurer les règles NAT/bridge
sudo systemctl restart docker
```

### Installer CrowdSec et le bouncer nftables

CrowdSec analyse automatiquement les journaux système/SSH de la VM et bloque les IP malveillantes au niveau du pare-feu (`nftables`, natif avec `firewalld` sur AlmaLinux 10) :

```bash
# 1. Ajouter le dépôt officiel CrowdSec (RPM)
curl -s https://install.crowdsec.net | sudo sh

# 2. Installer l'agent CrowdSec et le bouncer nftables
sudo dnf install -y crowdsec crowdsec-firewall-bouncer-nftables

# 3. Installer les collections Linux / SSH et activer les services
sudo cscli collections install crowdsecurity/linux crowdsecurity/sshd
sudo systemctl enable --now crowdsec crowdsec-firewall-bouncer

# 4. Vérifier le fonctionnement et les décisions actives
sudo cscli metrics
sudo cscli bouncers list
sudo cscli decisions list
```

*(Optionnel : rattachez l'instance à votre console CrowdSec via `sudo cscli console enroll <VOTRE_CLE_ENROLL>`.)*

---

## 7. Données persistantes et sauvegardes hors-VM (recommandé)

Toutes les données applicatives sont montées sur l'hôte dans `/opt/modelisation-app/workspace/` et survivent aux redémarrages et reconstructions Docker :

| Chemin sur l'hôte | Contenu |
| --- | --- |
| `workspace/modelisation/current/` | Fichiers HTML/CSS/JS/PNG/SWF actifs + dépôt `.git` (historique des versions & `git diff`) |
| `workspace/.db/comments.sqlite3` | Base SQLite3 centralisée : comptes admin/membres, secrets TOTP chiffrés, historique des mots de passe, sessions et commentaires |
| `workspace/.db/backups/` | Sauvegardes quotidiennes automatiques SQLite3 (`comments-YYYY-MM-DD.sqlite3`, rétention 30 jours) |
| `workspace/.db/error-traces.log` | Journal des traces d'erreur (SQLite3, connexions, santé conteneur/ngrok) |
| `workspace/.auth/whitelist.json` | Miroir sanitaire des comptes autorisés (sans mots de passe ni secrets TOTP) |

### Sauvegarde quotidienne vers Google Cloud Storage (GCS)

```bash
# 1. Créer un bucket privé (une seule fois)
gcloud storage buckets create gs://modelisation-backups-VOTRE-PROJET \
  --location=europe-west9 \
  --uniform-bucket-level-access

# 2. Planifier la copie quotidienne à 03h00 sur la VM
sudo tee /etc/cron.d/modelisation-gcs-backup > /dev/null <<'EOF'
0 3 * * * root /usr/bin/gcloud storage rsync -r /opt/modelisation-app/workspace/.db/backups gs://modelisation-backups-VOTRE-PROJET/sqlite-backups >> /var/log/modelisation-backup.log 2>&1
EOF
```

Activez également un **Snapshot schedule** quotidien sur le disque de la VM dans **Compute Engine -> Snapshots** (rétention 14 à 30 jours).

---

## 8. Exploitation, mise à jour et journaux

```bash
cd /opt/modelisation-app

# Suivre les journaux en temps réel
docker compose logs -f

# Suivre uniquement l'application ou uniquement ngrok
docker compose logs -f modelisation-app
docker compose logs -f ngrok

# Mettre à jour et reconstruire après modification du code
git pull
docker compose up -d --build

# Arrêter les services
docker compose down
```
