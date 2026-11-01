#!/usr/bin/env bash
# Lance test/e2e.cjs contre recall.gg (CT100) dans un Chrome headless jetable.
set -euo pipefail
cd "$(dirname "$0")/.."
pct push 100 test/e2e.cjs /tmp/recall-e2e.cjs
pct exec 100 -- bash -c "docker run --rm --network host -e BASE=${BASE:-http://192.168.1.60:3005} -v /tmp/recall-e2e.cjs:/usr/src/app/e2e.cjs zenika/alpine-chrome:with-puppeteer node e2e.cjs 2>&1 | grep -v -i 'dbus\|fontconfig'; s=\${PIPESTATUS[0]}; rm -f /tmp/recall-e2e.cjs; exit \$s"
