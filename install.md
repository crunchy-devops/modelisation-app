# Guide d'installation sur une VM GCP AlmaLinux 10 avec ngrok (HTTPS)

Ce guide explique comment dimensionner, créer et déployer **modelisation-app** (navigateur multi-panneaux, import jusqu'à 5 000 fichiers, historique Git local, liste blanche 48 h et base SQLite3 de commentaires avec sauvegardes quotidiennes) sur une instance **AlmaLinux 10** sur **Google Compute Engine (GCP)** en passant par **ngrok** pour la connectivité et le HTTPS.

> **Avantages avec ngrok :** aucun port entrant HTTP/HTTPS (80/443) à ouvrir sur le pare-feu GCP, aucune IP publique statique à réserver, et aucun reverse proxy local à maintenir — ngrok ouvre un tunnel sortant chiffré vers `127.0.0.1:3000` avec certificat HTTPS automatique.

---

## 1. Quelle taille de VM GCP choisir ?

| Profil d'usage | Type de machine GCP | vCPU | RAM | Disque (`pd-balanced`) | Coût estimé (Europe) |
| --- | --- | --- | --- | --- | --- |
| **Test / Petite équipe** (< 15 utilisateurs, imports < 1 000 fichiers) | `e2-small` (+ 2 Go swap) | 2 partagés | 2 Go | 20 Go | ~14 – 18 €/mois |
| **Recommandé (Production standard)** (15 – 50 utilisateurs, imports jusqu'à 5 000 fichiers, Git + SQLite3) | **`e2-medium`** | **2 partagés** | **4 Go** | **40 Go** | **~28 – 35 €/mois** |
| **Confort / Intensif** (imports massifs fréquents, gros historique Git) | `e2-standard-2` | 2 dédiés | 8 Go | 50 à 100 Go | ~55 – 65 €/mois |

- **Choix conseillé : `e2-medium` (2 vCPU, 4 Go RAM, disque `pd-balanced` de 40 Go, AlmaLinux 10)**.
- Les 4 Go de RAM assurent un `vite build` rapide et des imports volumineux sans saturation mémoire ; les 40 Go couvrent `workspace/modelisation/current/`, le dépôt `.git`, la base SQLite3 et les **30 jours de sauvegardes quotidiennes**.

---

## 2. Création de la VM AlmaLinux 10 sur GCP

Depuis votre poste (avec `gcloud`) ou **Cloud Shell** :

```bash
# Optionnel : vérifier le nom exact de la famille d'image AlmaLinux 10 disponible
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

## 3. Préparation d'AlmaLinux 10 (Node.js 22, Git, outils système)

Connectez-vous en SSH à la VM :

```bash
gcloud compute ssh modelisation-vm --zone=europe-west9-a
```

Mettez à jour le système et installez **Node.js 22** (inclus nativement dans AppStream sur AlmaLinux 10, nécessaire pour le module natif `node:sqlite`), `git`, `rsync`, `tar` et `cronie` :

```bash
sudo dnf update -y
sudo dnf install -y nodejs npm git curl rsync tar openssl cronie

# Vérifier les versions (Node >= 22.13 requis pour node:sqlite)
node -v
npm -v
git --version

# Activer crond pour les sauvegardes planifiées
sudo systemctl enable --now crond
```

Créez un utilisateur système dédié et le dossier applicatif :

```bash
sudo useradd --system --create-home --shell /bin/bash modelisation
sudo mkdir -p /opt/modelisation-app
sudo chown -R modelisation:modelisation /opt/modelisation-app
```

---

## 4. Déploiement de l'application

### 4.1 Transférer le code source sur la VM

Depuis votre poste local :

```bash
gcloud compute scp --recurse --zone=europe-west9-a \
  ./modelisation-app/* modelisation-vm:/tmp/modelisation-src/
```

Puis sur la VM :

```bash
sudo rsync -av --exclude node_modules --exclude dist /tmp/modelisation-src/ /opt/modelisation-app/
sudo rm -rf /tmp/modelisation-src
sudo chown -R modelisation:modelisation /opt/modelisation-app
```

### 4.2 Installer les dépendances et compiler le frontend

> Le projet ne contient pas de fichier `package-lock.json` : utilisez **`npm install --include=dev`** (et non `npm ci`) afin d'installer `vite`, `tsx` et toutes les dépendances requises.

```bash
sudo -u modelisation bash -c '
  set -e
  cd /opt/modelisation-app
  npm install --include=dev
  ./node_modules/.bin/vite --version
  npm run build
'
```

### 4.3 Configurer `.env`

Récupérez votre domaine statique ngrok (tableau de bord ngrok -> **Domains**, ex. `votre-app.ngrok-free.app`), puis créez `/opt/modelisation-app/.env` :

```bash
SESSION_KEY=$(openssl rand -hex 32)

sudo tee /opt/modelisation-app/.env > /dev/null <<EOF
NODE_ENV=production
PORT=3000
APP_URL=https://votre-app.ngrok-free.app
SESSION_SECRET=${SESSION_KEY}
ADMIN_EMAIL=votre-email-admin@domaine.fr
ADMIN_PASSWORD=CHANGEZ_CE_MOT_DE_PASSE_FORT
EOF

sudo chown modelisation:modelisation /opt/modelisation-app/.env
sudo chmod 600 /opt/modelisation-app/.env
```

> **Note :**
> - `ADMIN_EMAIL` reste strictement côté serveur et n'est jamais visible des autres utilisateurs.
> - Si `ADMIN_PASSWORD` est laissé vide, vous pouvez définir le mot de passe administrateur directement depuis l'interface au premier lancement.

---

## 5. Service `systemd` pour l'application

Créez `/etc/systemd/system/modelisation-app.service` :

```bash
sudo tee /etc/systemd/system/modelisation-app.service > /dev/null <<'EOF'
[Unit]
Description=modelisation-app (Express + React + Git + SQLite3)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=modelisation
Group=modelisation
WorkingDirectory=/opt/modelisation-app
EnvironmentFile=/opt/modelisation-app/.env
ExecStart=/opt/modelisation-app/node_modules/.bin/tsx server.ts
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/opt/modelisation-app/workspace

[Install]
WantedBy=multi-user.target
EOF

# Rétablir les contextes SELinux par précaution
sudo restorecon -Rv /opt/modelisation-app

sudo systemctl daemon-reload
sudo systemctl enable --now modelisation-app
sudo systemctl status modelisation-app
```

Vérifiez que l'application répond en local et que la base SQLite3 + la sauvegarde quotidienne sont prêtes :

```bash
curl -s http://127.0.0.1:3000/api/auth/status
echo ""
curl -s http://127.0.0.1:3000/api/comments/backups
```

---

## 6. Installation et configuration de ngrok (HTTPS permanent)

### 6.1 Installer le binaire officiel ngrok v3

```bash
curl -fsSL https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-amd64.tgz -o /tmp/ngrok.tgz
sudo tar -xzf /tmp/ngrok.tgz -C /usr/local/bin
sudo chmod 755 /usr/local/bin/ngrok
rm -f /tmp/ngrok.tgz

# Contexte SELinux exécutable pour systemd sur AlmaLinux 10
sudo restorecon -v /usr/local/bin/ngrok
ngrok version
```

### 6.2 Créer la configuration `/etc/ngrok/ngrok.yml`

Récupérez votre **Authtoken** et votre **Static Domain** depuis https://dashboard.ngrok.com :

```bash
sudo mkdir -p /etc/ngrok

sudo tee /etc/ngrok/ngrok.yml > /dev/null <<'EOF'
version: "2"
authtoken: COLLEZ_VOTRE_NGROK_AUTHTOKEN_ICI
tunnels:
  modelisation:
    proto: http
    addr: 127.0.0.1:3000
    domain: votre-app.ngrok-free.app
EOF

sudo chown root:modelisation /etc/ngrok/ngrok.yml
sudo chmod 640 /etc/ngrok/ngrok.yml
sudo restorecon -Rv /etc/ngrok
```

### 6.3 Lancer ngrok en service `systemd` permanent

```bash
sudo tee /etc/systemd/system/ngrok-modelisation.service > /dev/null <<'EOF'
[Unit]
Description=Tunnel HTTPS ngrok pour modelisation-app
After=network-online.target modelisation-app.service
Wants=network-online.target

[Service]
Type=simple
User=modelisation
Group=modelisation
ExecStart=/usr/local/bin/ngrok start --config /etc/ngrok/ngrok.yml modelisation
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now ngrok-modelisation
sudo systemctl status ngrok-modelisation
```

Vérifiez l'accès HTTPS public :

```bash
curl -fsS https://votre-app.ngrok-free.app/api/auth/status
```

---

## 7. Sécurité réseau (`firewalld` + SELinux + CrowdSec)

Sur AlmaLinux 10, conservez **SELinux en mode `Enforcing`** et vérifiez que `firewalld` n'autorise que **SSH** (aucun port 80, 443 ou 3000 ouvert en entrée grâce à ngrok) :

```bash
sudo systemctl enable --now firewalld
sudo firewall-cmd --permanent --remove-service=cockpit 2>/dev/null || true
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
getenforce
```

### Installer CrowdSec et le bouncer nftables (remplace fail2ban)

CrowdSec analyse automatiquement les journaux système/SSH et bloque les IP malveillantes au niveau du pare-feu (`nftables`, natif avec `firewalld` sur AlmaLinux 10) :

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

*(Optionnel : vous pouvez aussi rattacher l'instance à votre console CrowdSec via `sudo cscli console enroll <VOTRE_CLE_ENROLL>`.)*

---

## 8. Données persistantes et sauvegardes hors-VM (recommandé)

Toutes les données applicatives sont centralisées dans `/opt/modelisation-app/workspace/` :

| Chemin | Contenu |
| --- | --- |
| `workspace/modelisation/current/` | Fichiers HTML/CSS/JS/PNG/SWF actifs + dépôt `.git` (historique des versions & `git diff`) |
| `workspace/.auth/whitelist.json` | Compte administrateur et liste blanche hachée (mots de passe 48 h) |
| `workspace/.db/comments.sqlite3` | Base SQLite3 centralisée des commentaires et de leur historique complet |
| `workspace/.db/backups/` | Sauvegardes quotidiennes automatiques SQLite3 (`comments-YYYY-MM-DD.sqlite3`, rétention 30 jours) |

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

## 9. Mise à jour et journaux

### Mettre à jour l'application

```bash
sudo -u modelisation bash -c '
  set -e
  cd /opt/modelisation-app
  git pull
  npm install --include=dev
  npm run build
'
sudo restorecon -Rv /opt/modelisation-app
sudo systemctl restart modelisation-app
```

### Consulter les journaux

```bash
sudo journalctl -u modelisation-app -f
sudo journalctl -u ngrok-modelisation -f
```
