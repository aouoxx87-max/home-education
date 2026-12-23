import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Uvicorn selects a free loopback port; restart only the child we created.
export async function isolatedServer(live: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'xingya-ark-vision-')),
    backend = resolve('../backend')
  let child: ChildProcess | undefined,
    port = 0
  async function start() {
    child = spawn(
      resolve(backend, '.venv/bin/python'),
      ['-m', 'uvicorn', ...(live ? ['app.main:app'] : ['--app-dir','tests','browser_fixture:app']), '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: backend,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          ...process.env,
          ...(!live ? { SEED_API_KEY: '' } : {}),
          XINGYA_VISION_DIR: dir,
          XINGYA_SESSION_COOKIE: 'v1_test_session',
          XINGYA_LIBRARY_COOKIE: 'v1_test_library',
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
    restart: async () => {
      await stop()
      await start()
    },
  }
}
