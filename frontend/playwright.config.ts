import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  use: {
    launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH },
    channel: process.env.PLAYWRIGHT_CHANNEL,
    locale: 'zh-CN',
    trace: 'off',
  },
})
