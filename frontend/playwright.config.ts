import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const port = Number(process.env.XINGYA_E2E_PORT || 18641)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    locale: 'zh-CN',
    trace: 'off',
  },
  webServer: process.env.XINGYA_E2E_STANDALONE
    ? undefined
    : {
        env: {
          SEED_API_KEY: '',
          XINGYA_SESSION_COOKIE: 'v1_pw_session',
          XINGYA_LIBRARY_COOKIE: 'v1_pw_library',
          XINGYA_VISION_DIR: process.env.XINGYA_E2E_DATA || resolve('test-results', 'papers'),
        },
        command: `.venv/bin/python -m uvicorn --app-dir tests browser_fixture:app --port ${port}`,
        cwd: '../backend',
        url: baseURL,
      },
})
