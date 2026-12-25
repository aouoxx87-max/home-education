#!/usr/bin/env bash
# 仅在本机回环地址提供共享截图。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
port=${ARK_PREVIEW_PORT:-8523}
[[ $port =~ ^[1-9][0-9]{1,4}$ && $port != 8011 ]] && (( 10#$port >= 1024 && 10#$port <= 65535 )) || { printf '请使用专属的空闲端口（不可为 8011）。\n' >&2; exit 2; }
if (: >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then printf '端口已使用；保留现有服务。\n' >&2; exit 1; fi
export XINGYA_VISION_DIR="${XINGYA_VISION_DIR:-$PWD/.vision-private/preview}"
[[ ! -e "$XINGYA_VISION_DIR/papers.sqlite3" ]] || { printf '请为共享截图使用独立目录。\n' >&2; exit 1; }
unset XINGYA_VITE_PORT
umask 077
(
  if [[ -x /opt/homebrew/opt/node@22/bin/node ]]; then export PATH="/opt/homebrew/opt/node@22/bin:$PATH"; fi
  npm ci --prefix frontend --include=dev --include=optional --no-audit --no-fund
  npm run build --prefix frontend
  uv sync --project backend --frozen
)
printf '笑笑错题本：http://ark-vision.localhost:%s/\n' "$port"
exec backend/.venv/bin/python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port "$port" --no-access-log --no-proxy-headers
