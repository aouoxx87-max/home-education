import { expect, test, type Page } from '@playwright/test'

async function image(page: Page, blank = false) {
  const encoded = await page.evaluate((empty) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1000
    canvas.height = 900
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    if (!empty) {
      ctx.fillStyle = 'black'
      ctx.font = '50px Arial'
      ctx.fillText('1.  45 + 32 =', 85, 130)
      ctx.fillText('2.  (       )', 85, 290)
      ctx.fillText('A. 20     B. 30     C. 40', 140, 385)
      ctx.fillText('3.  12 + 24 =', 85, 555)
      ctx.lineWidth = 5
      ctx.strokeRect(300, 620, 340, 180)
    }
    return canvas.toDataURL('image/jpeg', 0.96).split(',')[1]
  }, blank)
  return { name: '练习.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(encoded, 'base64') }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.getByText('一键体验').click()
  await page.getByRole('link', { name: '上传错题', exact: false }).click()
})

test('模拟方舟、分题预览、草稿恢复与逐题确认', async ({ page }) => {
  let sends = 0
  page.on('request', r => { if (r.method() === 'POST' && r.url().includes('/papers')) sends++ })
  await expect(page.getByText(/所选图片将发送至火山方舟/)).toBeVisible()
  const file = await image(page)
  const input = page.getByLabel('试卷图片')
  await input.setInputFiles(file)
  await page.getByText('旋转').click()
  await page.getByRole('button',{name:'删除',exact:true}).click()
  await expect(page.getByRole('button',{ name:'开始识别', exact:true })).toBeDisabled()
  expect(sends).toBe(0)
  await input.setInputFiles(file)
  await page.getByRole('button',{ name:'开始识别', exact:true }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(3, { timeout: 30000 })
  await page.getByRole('button', { name: '校对第 1 题' }).click()
  await expect(page.locator('.frame')).toHaveCount(3)
  await page.getByLabel('公式', { exact: true }).fill('45 + 32 =')
  await page.getByRole('button', { name: '确认校对' }).click()
  await page.reload()
  await page.getByRole('button', { name: '校对第 2 题' }).click()
  await expect(page.getByLabel('选项', { exact: true })).toHaveCount(3)
  await page.getByRole('button', { name: '确认校对' }).click()
  await page.getByRole('button', { name: '校对第 3 题' }).click()
  await page.getByText('重新裁剪').click()
  await page.getByText('应用裁剪').click()
  await page.getByRole('button', { name: '确认校对' }).click()
  await page.getByRole('link', { name: /返回历史错题/ }).click()
  await page.getByRole('link', { name: '上传错题', exact: false }).click()
  await input.setInputFiles(file)
  await page.getByRole('button',{ name:'开始识别', exact:true }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(3)
})

test('空白卷显示识别失败，在同一张试卷重试', async ({ page }) => {
  await page.getByLabel('试卷图片').setInputFiles(await image(page, true))
  await page.getByRole('button',{ name:'开始识别', exact:true }).click()
  const failed = page.getByRole('heading', { name: '识别未完成' })
  await expect(failed).toBeVisible({ timeout: 30000 })
  const retry = page.waitForResponse((response) => response.url().endsWith('/retry'))
  await page.getByText('重试识别', { exact: true }).click()
  await page.getByRole('button',{name:'取消',exact:true}).click()
  await expect(failed).toBeVisible()
  await page.getByText('重试识别',{exact:true}).click()
  await page.getByRole('button',{name:'确认发送至方舟重试'}).click()
  expect((await retry).status()).toBe(202)
  await expect(failed).toBeVisible()
  await page.getByRole('link', { name: /返回历史错题/ }).click()
  await page.getByRole('link', { name: '上传错题', exact: false }).click()
  await expect(page.locator('.recent button')).toHaveCount(1)
})

test('单题图片按一个来源保存并默认选中', async ({ page }) => {
  await page.getByLabel('图片类型').selectOption('single')
  await page.getByLabel('试卷图片').setInputFiles(await image(page))
  await page.getByRole('button',{ name:'开始识别', exact:true }).click()
  await expect(page.getByRole('heading', { name: '哪些题做错了？' })).toBeVisible({ timeout: 30000 })
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await expect(page.getByRole('checkbox')).toBeChecked()
})
