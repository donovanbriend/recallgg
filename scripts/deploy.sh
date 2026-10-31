#!/usr/bin/env bash
# Déploie recall.gg dans le CT100 : archive des fichiers suivis par git → pct push → build → nettoyage.
# Usage : scripts/deploy.sh   (depuis n'importe où sur l'hôte Proxmox)
set -euo pipefail
cd "$(dirname "$0")/.."
CT=100; DEST=/opt/faille; TGZ=/tmp/faille-deploy.tgz
if [ -n "$(git status --porcelain)" ]; then echo "⚠ modifications non commitées (déployées quand même)"; fi
# Fichiers suivis + modifiés, hors config/ (bind-mount édité en place sur le serveur).
git ls-files -co --exclude-standard | grep -v '^config/' | tar czf "$TGZ" -T -
pct push $CT "$TGZ" "$TGZ"
pct exec $CT -- bash -c "cd $DEST && tar xzf $TGZ && rm $TGZ && docker compose up -d --build 2>&1 | tail -3 && docker builder prune -af >/dev/null && docker image prune -f >/dev/null"
rm -f "$TGZ"
for i in $(seq 1 30); do
  if curl -fsS http://192.168.1.60:3005/healthz >/dev/null 2>&1; then echo "✓ recall.gg en ligne ($(git rev-parse --short HEAD))"; exit 0; fi
  sleep 2
done
echo "✗ /healthz ne répond pas après 60 s"; pct exec $CT -- docker logs --tail 30 faille; exit 1
