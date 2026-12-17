import { expect, test, type Page } from '@playwright/test'

async function image(page: Page, blank = false) {
  const encoded = await page.evaluate(empty => {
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
    return canvas.toDataURL('image/jpeg', .96).split(',')[1]
  }, blank)
  return { name: '练习.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(encoded, 'base64') }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.getByText('一键体验').click()
  await page.getByText('错题上传', { exact: true }).click()
})

test('本地识别、分题预览、草稿恢复与逐题确认', async ({ page }) => {
  const file = await image(page)
  const input = page.getByLabel('试卷图片')
  await input.setInputFiles(file)
  await page.getByText('旋转').click()
  await page.getByText('删除').click()
  await expect(page.getByText('开始识别')).toBeDisabled()
  await input.setInputFiles(file)
  await page.getByText('开始识别').click()
  await expect(page.getByText('已识别 3 题')).toBeVisible({ timeout: 30000 })
  await expect(page.locator('.frame')).toHaveCount(3)
  await expect(page.locator('.result-row').first()).toContainText(/45\s*\+\s*32/)
  await expect(page.locator('.choices').nth(1)).toContainText('30')
  await expect(page.locator('.mini img')).toBeVisible()
  await page.getByText('开始校对').click()
  await page.getByLabel('公式', { exact: true }).fill('45 + 32 = 77')
  await page.getByText('保存草稿').click()
  await expect(page.getByText('草稿已保存')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '错题上传' }).click()
  await page.getByText('继续校对', { exact: false }).click()
  await expect(page.getByLabel('公式', { exact: true })).toHaveValue('45 + 32 = 77')
  await page.getByText('确认并下一题').click()
  await expect(page.getByLabel('选项', { exact: true })).toHaveCount(3)
  await page.getByText('确认并下一题').click()
  await page.getByText('重新裁剪').click()
  await page.getByText('应用裁剪').click()
  await page.getByText('完成校对').click()
  await expect(page.getByText('全部已校对')).toBeVisible()
  await page.getByText('返回上传').click()
  await input.setInputFiles(file)
  await page.getByText('开始识别').click()
  await expect(page.getByText('全部已校对')).toBeVisible()
  await expect(page.locator('.result-row')).toHaveCount(3)
})

test('空白卷显示识别失败，在同一张试卷重试', async ({ page }) => {
  await page.getByLabel('试卷图片').setInputFiles(await image(page, true))
  await page.getByText('开始识别').click()
  const failed = page.getByRole('heading', { name: '识别失败' })
  await expect(failed).toBeVisible({ timeout: 30000 })
  const retry = page.waitForResponse(response => response.url().endsWith('/retry'))
  await page.getByText('重试', { exact: true }).click()
  expect((await retry).status()).toBe(202)
  await expect(failed).toBeVisible()
  await page.getByText('返回上传').click()
  await expect(page.locator('.recent button')).toHaveCount(1)
})
