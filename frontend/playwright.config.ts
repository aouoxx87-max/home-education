import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: 'http://127.0.0.1:8011',
    channel: process.env.PLAYWRIGHT_CHANNEL,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
  },
  webServer: {
    env: { XINGYA_PAPER_DIR: resolve('test-results', 'papers') },
    command: 'uv run --frozen uvicorn app.main:app --port 8011',
    cwd: '../backend',
    url: 'http://127.0.0.1:8011',
  },
})
