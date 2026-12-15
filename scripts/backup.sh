#!/usr/bin/env bash
# Sauvegarde les données non régénérables de recall.gg (pronos, push, VAPID, games…) sur l'hôte.
# Les images, timelines et pages wiki sont des caches : exclues. Garde 14 sauvegardes.
set -euo pipefail
CT=${CT:-100}; OUT=${OUT:-$HOME/backups/recall}; KEEP=14
mkdir -p "$OUT"
NAME="recall-$(date +%Y%m%d-%H%M).tgz"
pct exec $CT -- tar czf /tmp/$NAME -C /opt/faille --exclude=data/img --exclude=data/timelines --exclude=data/wiki data config
pct pull $CT /tmp/$NAME "$OUT/$NAME"
pct exec $CT -- rm -f /tmp/$NAME
tar tzf "$OUT/$NAME" data/vapid.json >/dev/null # archive lisible et complète
ls -1t "$OUT"/recall-*.tgz | tail -n +$((KEEP+1)) | xargs -r rm -f
echo "✓ $OUT/$NAME ($(du -h "$OUT/$NAME" | cut -f1))"
