import { test as base } from '@playwright/test'
import { rmSync } from 'node:fs'
import { isolatedServer } from './isolated-server'

// 截图跨会话共享，每个用例需要自己的空主库。
export const test = base.extend<{ server: Awaited<ReturnType<typeof isolatedServer>> }>({
  baseURL: async ({ server }, use) => use(server.url),
  server: async ({}, use) => {
    const server = await isolatedServer()
    try {
      await use(server)
    } finally {
      await server.stop()
      rmSync(server.dir, { recursive: true, force: true })
    }
  },
})
