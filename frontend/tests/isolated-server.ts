import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Uvicorn selects a free loopback port; restart only the child we created.
export async function isolatedServer() {
  const dir = mkdtempSync(join(tmpdir(), 'xiaoxiao-upload-')),
    backend = resolve('../backend')
  let child: ChildProcess | undefined,
    port = 0
  async function start(vitePort?: number) {
    child = spawn(
      resolve(backend, '.venv/bin/python'),
      ['-m', 'uvicorn', 'app.main:app', '--no-proxy-headers', '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: backend,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          ...process.env,
          SEED_API_KEY: '',
          XINGYA_VITE_PORT: vitePort ? String(vitePort) : '',
          XINGYA_VISION_DIR: dir,
        },
      },
    )
    for (let i = 0; i < 200; i++) {
      if (child.exitCode !== null) throw Error('隔离服务未启动')
      const line = child.stderr?.read()?.toString() ?? ''
      const match = line.match(/Uvicorn running on http:\/\/127\.0\.0\.1:(\d+)/)
      if (match) {
        port = Number(match[1])
        return
      }
      await delay(100)
    }
    throw Error('隔离服务启动超时')
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await exited
    }
  }
  await start()
  return {
    url: `http://127.0.0.1:${port}`,
    stop,
    dir,
    restart: async (vitePort?: number) => {
      await stop()
      await start(vitePort)
    },
  }
}
