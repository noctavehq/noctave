#!/usr/bin/env bash
# Deploy the Noctave static site to the VPS (served by nginx at https://noctave.org).
#
#   ./deploy.sh            upload changed files, keep anything already on the server
#   ./deploy.sh --prune    also delete server files that no longer exist locally
#                          (shows the list first and asks before deleting)
#
# Override the target with env vars: HOST=root@1.2.3.4 REMOTE=/var/www/noctave ./deploy.sh
set -euo pipefail

HOST="${HOST:-root@203.194.113.116}"
REMOTE="${REMOTE:-/var/www/noctave}"
DOMAIN="${DOMAIN:-noctave.org}"
cd "$(dirname "$0")"
# the live testnet record shown in the On chain section
[ -f engine/data/testnet.json ] && cp engine/data/testnet.json assets/testnet.json
[ -f engine/data/testnet-accel.json ] && cp engine/data/testnet-accel.json assets/testnet-accel.json

# Only what the page serves. engine/, brand/, tutorials/ and backups stay local.
FILES=(index.html favicon.ico ENGINE.md README.md assets)
RSYNC=(rsync -az --human-readable --exclude .DS_Store)

for f in "${FILES[@]}"; do [ -e "$f" ] || { echo "missing: $f" >&2; exit 1; }; done

# ./deploy.sh --studio : update the owner panel (/studio, /api/token) and restart it. Its data and keys stay on the server.
if [ "${1:-}" = "--studio" ]; then
  rsync -az --exclude node_modules --exclude data studio/ "$HOST:/opt/noctave/studio/"
  ssh "$HOST" "cd /opt/noctave/studio && npm ci --omit=dev --silent && systemctl restart noctave-studio && systemctl is-active noctave-studio"
  exit 0
fi

if [ "${1:-}" = "--prune" ]; then
  echo "Files on the server that would be deleted:"
  "${RSYNC[@]}" --delete --dry-run --itemize-changes "${FILES[@]}" "$HOST:$REMOTE/" | grep '^\*deleting' || echo "  (none)"
  read -r -p "Delete these files from $HOST:$REMOTE? [y/N] " ok
  [ "$ok" = "y" ] || [ "$ok" = "Y" ] || { echo "Cancelled."; exit 1; }
  RSYNC+=(--delete)
fi

echo "Uploading to $HOST:$REMOTE ..."
ssh "$HOST" "mkdir -p '$REMOTE'"
"${RSYNC[@]}" --stats "${FILES[@]}" "$HOST:$REMOTE/" | grep -E 'Number of regular files transferred|Total transferred file size'
ssh "$HOST" "chown -R nginx:nginx '$REMOTE' && find '$REMOTE' -type d -exec chmod 755 {} + && find '$REMOTE' -type f -exec chmod 644 {} +"

echo "Checking https://$DOMAIN ..."
code=$(curl -s -o /dev/null -w '%{http_code}' "https://$DOMAIN/" || true)
if [ "$code" = "200" ]; then echo "Live: https://$DOMAIN (HTTP $code)"; else echo "Warning: https://$DOMAIN returned HTTP $code" >&2; exit 1; fi
