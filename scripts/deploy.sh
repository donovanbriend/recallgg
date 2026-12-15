#!/usr/bin/env bash
# Déploie recall.gg dans le CT100 : archive des fichiers suivis par git → pct push → build → nettoyage.
# Usage : scripts/deploy.sh   (depuis n'importe où sur l'hôte Proxmox)
set -euo pipefail
cd "$(dirname "$0")/.."
CT=${CT:-100}; DEST=/opt/faille; TGZ=/tmp/faille-deploy.tgz
# Garde-fou : pas de déploiement si un test unitaire échoue (SKIP_TESTS=1 pour forcer en urgence).
if [ "${SKIP_TESTS:-}" != 1 ]; then
  npm test --silent > /tmp/recall-tests.log 2>&1 || { grep -E '^not ok|error:|expected|actual' /tmp/recall-tests.log | head -30; echo "✗ tests en échec : déploiement annulé (détails : /tmp/recall-tests.log)"; exit 1; }
  echo "✓ $(grep -oE '^# pass [0-9]+' /tmp/recall-tests.log | cut -d' ' -f3) tests"
fi
# Garde-fou : la prod = origin/main, rien d'autre (FORCE=1 pour déployer autre chose en urgence).
if [ "${FORCE:-}" != 1 ]; then
  git fetch -q origin main
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || { echo "✗ pas sur main (FORCE=1 pour forcer)"; exit 1; }
  [ -z "$(git status --porcelain)" ] || { echo "✗ modifications non commitées (FORCE=1 pour forcer)"; exit 1; }
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "✗ main local ≠ origin/main : git pull / git push d'abord (FORCE=1 pour forcer)"; exit 1; }
elif [ -n "$(git status --porcelain)" ]; then echo "⚠ modifications non commitées (déployées quand même)"; fi
# Fichiers suivis + modifiés, hors config/ (bind-mount édité en place sur le serveur).
# config/ va dans config.defaults/ : copié seulement si absent sur le serveur (cp -n), jamais écrasé.
STAGE=$(mktemp -d); chmod 755 "$STAGE"; git ls-files -co --exclude-standard | grep -v '^config/' | tar cf - -T - | tar xf - -C "$STAGE"
mkdir -p "$STAGE/config.defaults" && cp config/*.json "$STAGE/config.defaults/"
tar czf "$TGZ" -C "$STAGE" . && rm -rf "$STAGE"
pct push $CT "$TGZ" "$TGZ"
pct exec $CT -- bash -c "cd $DEST && tar xzf $TGZ && rm $TGZ && cp -n config.defaults/*.json config/ && chown 1000:1000 config/*.json && rm -rf config.defaults && docker compose up -d --build 2>&1 | tail -3 && docker builder prune -af >/dev/null && docker image prune -f >/dev/null"
rm -f "$TGZ"
URL=${URL:-http://$(pct exec $CT -- hostname -I | cut -d" " -f1):3005}
for i in $(seq 1 30); do
  if curl -fsS $URL/healthz >/dev/null 2>&1; then echo "✓ recall.gg en ligne ($(git rev-parse --short HEAD))"; exit 0; fi
  sleep 2
done
echo "✗ /healthz ne répond pas après 60 s"; pct exec $CT -- docker logs --tail 30 faille; exit 1
