#!/usr/bin/env bash
set -euo pipefail
PORT="${1:-8081}"
echo "Starting 《灰烬圣所：暗影地牢 手机版》 at http://0.0.0.0:${PORT}"
echo "Open on your phone via http://<Your-LAN-IP>:${PORT} or locally at http://127.0.0.1:${PORT}"
cd "$(dirname "$0")"
python3 -m http.server "${PORT}" --bind 0.0.0.0
