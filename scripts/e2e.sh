#!/usr/bin/env bash
# Lance test/e2e.cjs contre recall.gg (CT100) dans un Chrome headless jetable.
set -euo pipefail
cd "$(dirname "$0")/.."
CT=${CT:-100}
BASE=${BASE:-http://$(pct exec $CT -- hostname -I | cut -d" " -f1):3005}
pct push $CT test/e2e.cjs /tmp/recall-e2e.cjs
pct exec $CT -- bash -c "docker run --rm --network host -e BASE=$BASE -v /tmp/recall-e2e.cjs:/usr/src/app/e2e.cjs zenika/alpine-chrome:with-puppeteer node e2e.cjs 2>&1 | grep -v -i 'dbus\|fontconfig'; s=\${PIPESTATUS[0]}; rm -f /tmp/recall-e2e.cjs; exit \$s"
