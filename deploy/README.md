# Déploiement Production — modelisation-app

Ce dossier contient l'architecture complète prête pour la production :
- **Backend Go 1.23** (`deploy/backend/main.go`) : gestion du répertoire HTML/CSS/médias, historique Git local avec `git diff` et authentification par liste blanche avec mots de passe temporaires valides 48 heures (sans SMTP ni validation Git distante).
- **Frontend Vue.js 3** (`deploy/frontend/`) : interface responsive servie par Nginx avec proxy interne vers l'API Go.
- **Traefik v3 + Let's Encrypt** (`deploy/traefik/traefik.yml`) : émission et renouvellement automatiques des certificats HTTPS TLS.
- **CrowdSec + Bouncer** (`deploy/crowdsec/acquis.yaml`, `deploy/docker-compose.yml`) : détection comportementale en temps réel et blocage des adresses IP malveillantes via ForwardAuth.

## Étapes de mise en ligne

1. Créez le fichier `.env` dans `deploy/` avec vos valeurs :
   ```bash
   APP_DOMAIN=modelisation.votre-domaine.fr
   ACME_EMAIL=admin@votre-domaine.fr
   SESSION_SECRET=$(openssl rand -hex 32)
   ADMIN_PASSWORD=
   CROWDSEC_BOUNCER_KEY=
   ```
2. Démarrez CrowdSec puis générez la clé API du bouncer Traefik :
   ```bash
   docker compose up -d crowdsec
   docker exec modelisation-crowdsec cscli bouncers add traefik-bouncer
   ```
3. Reportez la clé obtenue dans `CROWDSEC_BOUNCER_KEY`, puis lancez toute la stack :
   ```bash
   docker compose up -d --build
   ```
4. Vérifiez l'obtention du certificat Let's Encrypt et les décisions CrowdSec :
   ```bash
   docker compose logs -f traefik
   docker exec modelisation-crowdsec cscli decisions list
   ```
