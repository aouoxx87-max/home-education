import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'

// Seed a legacy record only in the offline recognition fixture. The new
// screenshot UI must never need to submit a paper to reach a saved detail.
export async function openLegacyPaper(page: Page, file: { name: string; mimeType: string; buffer: Buffer }, mode = 'page') {
  await expect(page.getByRole('heading', {name:/历史错题|上传错题截图/})).toBeVisible()
  const origin = new URL(page.url()).origin
  const res = await page.request.post(`${origin}/api/subjects/math/papers?mode=${mode}`, {
    multipart: {file, consent:'send-to-ark', requestId:randomUUID()},
  })
  expect(res.status()).toBe(202)
  const { id } = await res.json()
  await page.goto(origin + '/#math'); await page.reload()
  await page.getByText('更多', {exact:true}).click()
  await page.getByRole('button', {name:'上传记录',exact:true}).click()
  await page.getByRole('region',{name:'原试卷上传记录'}).locator(`a[href="#math/paper/${id}"]`).click()
}
