#!/usr/bin/env bash
# Scénarios e2e (test/flows.cjs) contre un serveur jetable (test/flows-server.js) sur l'hôte, Chrome headless sur CT100.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-3995}
HOST_IP=$(hostname -I | cut -d' ' -f1)
node test/flows-server.js "$PORT" > /tmp/recall-flows-server.log 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do grep -q "prêt" /tmp/recall-flows-server.log && break; sleep 0.5; done
grep -q "prêt" /tmp/recall-flows-server.log || { cat /tmp/recall-flows-server.log; exit 1; }
pct push 100 test/flows.cjs /tmp/recall-flows.cjs
pct exec 100 -- bash -c "docker run --rm --network host -e BASE=http://$HOST_IP:$PORT -v /tmp/recall-flows.cjs:/usr/src/app/flows.cjs zenika/alpine-chrome:with-puppeteer node flows.cjs 2>&1 | grep -v -i 'dbus\|fontconfig'; s=\${PIPESTATUS[0]}; rm -f /tmp/recall-flows.cjs; exit \$s"
