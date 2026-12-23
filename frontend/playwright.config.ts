import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: 'http://127.0.0.1:18641',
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
          XINGYA_VISION_DIR: resolve('test-results', 'papers'),
        },
        command: '.venv/bin/python -m uvicorn --app-dir tests browser_fixture:app --port 18641',
        cwd: '../backend',
        url: 'http://127.0.0.1:18641',
      },
})
