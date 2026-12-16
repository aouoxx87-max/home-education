#!/usr/bin/env bash
set -euo pipefail

FRONTEND_PORT=${FRONTEND_PORT:-5173}
export BACKEND_PORT=${BACKEND_PORT:-8000}
backend_pid=''
frontend_pid=''

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  select_project_node
  check_environment
  (cd backend && UV_PROJECT_ENVIRONMENT=.venv uv sync --frozen)
  (cd frontend && prepare_frontend)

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

select_project_node() {
  local major candidate version
  major=$(<.nvmrc)
  # Apple Silicon 上的 PATH 可能优先指向通过 Rosetta 运行的 Node.js。
  while IFS= read -r candidate; do
    [[ -x "$candidate" ]] || continue
    version=$("$candidate" --version 2>/dev/null) || continue
    if [[ "$version" =~ ^v${major}\.([0-9]+)\.[0-9]+$ ]] && (( BASH_REMATCH[1] >= 12 )); then
      export PATH="${candidate%/*}:$PATH"
      return 0
    fi
  done < <(
    printf '%s\n' "/opt/homebrew/opt/node@$major/bin/node"
    type -ap node || true
    printf '%s\n' "/usr/local/opt/node@$major/bin/node"
  )
  echo "需要 Node.js ${major}.12.0 或更高的 ${major}.x 版本。请在项目根目录执行 nvm install && nvm use，或安装 node@${major}。" >&2
  return 1
}

check_environment() {
  local tool port
  for tool in npm uv curl; do
    if ! command -v "$tool" >/dev/null; then
      echo "缺少 ${tool}，请先安装后再启动。" >&2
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

prepare_frontend() {
  local runtime stamp=node_modules/.xingya-runtime
  runtime=$(node -p '[process.platform, process.arch, process.version].join(" ")')
  echo "前端运行环境  $runtime"

  if [[ ! -f "$stamp" || "$(<"$stamp")" != "$runtime" ]]; then
    echo "首次启动或运行环境变化，正在安装匹配的前端依赖。"
  elif [[ package-lock.json -nt "$stamp" || package.json -nt "$stamp" ]]; then
    echo "前端依赖清单已更新，正在同步依赖。"
  elif verify_frontend >/dev/null 2>&1; then
    return 0
  else
    echo "前端依赖校验失败，正在自动修复一次。"
  fi

  if ! npm ci --include=dev --include=optional --no-audit --no-fund; then
    echo "前端依赖安装失败，请检查上方 npm 日志。" >&2
    return 1
  fi
  if ! verify_frontend; then
    echo "重装后 Vite、Rolldown 或 TypeScript 仍不可用。请检查 npm 的平台配置和原生包下载日志（${runtime}）。" >&2
    return 1
  fi
  printf '%s\n' "$runtime" > "$stamp"
}

verify_frontend() {
  [[ -x node_modules/.bin/vite ]] &&
    node --input-type=module -e "import 'rolldown'; import 'vite'" &&
    node node_modules/.bin/tsc --version >/dev/null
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
