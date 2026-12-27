# Guide d'installation sur une VM GCP AlmaLinux 10 avec Docker Compose, ngrok (HTTPS) et CrowdSec

Ce guide explique comment dimensionner, créer et déployer **modelisation-app** (navigateur multi-panneaux, import jusqu'à 5 000 fichiers, historique Git local, liste blanche 48 h et base SQLite3 de commentaires avec sauvegardes quotidiennes) sur une VM **AlmaLinux 10** dans **Google Compute Engine (GCP)** à l'aide de **`docker-compose.yml`** (application + tunnel HTTPS **ngrok**) et **CrowdSec**.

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
ADMIN_PASSWORD=CHANGEZ_CE_MOT_DE_PASSE_FORT
NGROK_AUTHTOKEN=COLLEZ_VOTRE_NGROK_AUTHTOKEN_ICI
NGROK_DOMAIN=votre-app.ngrok-free.app
EOF

chmod 600 /opt/modelisation-app/.env
```

> **Note :**
> - `ADMIN_EMAIL` reste strictement côté serveur et n'est jamais visible des autres utilisateurs.
> - Si `ADMIN_PASSWORD` est laissé vide, vous pouvez définir le mot de passe administrateur directement depuis l'interface au premier lancement.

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

## 5. Sécurité réseau (`firewalld` + SELinux + CrowdSec)

Sur AlmaLinux 10, conservez **SELinux en mode `Enforcing`** (géré automatiquement par le drapeau `:Z` dans `docker-compose.yml`) et vérifiez que `firewalld` n'autorise que **SSH** (aucun port 80, 443 ou 3000 ouvert en entrée grâce à ngrok) :

```bash
sudo systemctl enable --now firewalld
sudo firewall-cmd --permanent --remove-service=cockpit 2>/dev/null || true
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
getenforce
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

## 6. Données persistantes et sauvegardes hors-VM (recommandé)

Toutes les données applicatives sont montées sur l'hôte dans `/opt/modelisation-app/workspace/` et survivent aux redémarrages et reconstructions Docker :

| Chemin sur l'hôte | Contenu |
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

## 7. Exploitation, mise à jour et journaux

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
