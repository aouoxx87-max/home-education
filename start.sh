#!/usr/bin/env bash
set -euo pipefail

FRONTEND_PORT=${FRONTEND_PORT:-5173}
export BACKEND_PORT=${BACKEND_PORT:-8000}
backend_pid=''
frontend_pid=''

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  check_environment
  install_dependencies

  trap stop_services EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  (cd backend && exec .venv/bin/python -m uvicorn app.main:app \
    --host 127.0.0.1 --port "$BACKEND_PORT" --reload --reload-dir app) &
  backend_pid=$!
  wait_until_ready "$backend_pid" "$BACKEND_PORT"

  (cd frontend && exec node node_modules/.bin/vite \
    --host 127.0.0.1 --port "$FRONTEND_PORT" --strictPort) &
  frontend_pid=$!
  wait_until_ready "$frontend_pid" "$FRONTEND_PORT"

  printf '\n星芽学园已启动\n网页  http://127.0.0.1:%s/\n接口  http://127.0.0.1:%s/docs\n按 Ctrl+C 停止两个服务。\n\n' \
    "$FRONTEND_PORT" "$BACKEND_PORT"
  monitor_services
}

check_environment() {
  local tool port
  for tool in node npm uv curl; do
    if ! command -v "$tool" >/dev/null; then
      echo "缺少 $tool，请先安装后再启动。" >&2
      return 1
    fi
  done
  if [[ "$FRONTEND_PORT" == "$BACKEND_PORT" ]]; then
    echo "前后端需要使用不同端口。" >&2
    return 1
  fi
  for port in "$FRONTEND_PORT" "$BACKEND_PORT"; do
    if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
      echo "端口无效，请使用 1 到 65535 之间的整数。" >&2
      return 1
    fi
    if (: >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "端口 $port 已占用。请先停止已有服务，或通过 FRONTEND_PORT 和 BACKEND_PORT 指定其他端口。" >&2
      return 1
    fi
  done
}

install_dependencies() {
  (cd backend && UV_PROJECT_ENVIRONMENT=.venv uv sync --frozen)
  local installed=frontend/node_modules/.package-lock.json
  if [[ ! -x frontend/node_modules/.bin/vite || frontend/package-lock.json -nt "$installed" || frontend/package.json -nt "$installed" ]]; then
    npm ci --prefix frontend --no-audit --no-fund
  fi
}

wait_until_ready() {
  local pid=$1 port=$2 deadline=$((SECONDS + 30))
  while kill -0 "$pid" 2>/dev/null && ((SECONDS < deadline)); do
    if curl --noproxy '*' -fs --max-time 1 "http://127.0.0.1:$port/api/session" >/dev/null; then
      return 0
    fi
    sleep 0.25
  done
  echo "端口 $port 的服务启动失败或超时，请检查上方日志。" >&2
  return 1
}

monitor_services() {
  # macOS 自带的 Bash 3.2 没有 wait -n。
  while kill -0 "$backend_pid" 2>/dev/null && kill -0 "$frontend_pid" 2>/dev/null; do
    sleep 1
  done
  echo "一个服务已退出，正在停止另一个服务。" >&2
  return 1
}

stop_services() {
  local pid
  for pid in "$frontend_pid" "$backend_pid"; do
    if [[ -n "$pid" ]]; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  wait
}

main
