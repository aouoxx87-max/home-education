import { expect, test } from '@playwright/test'

const upload = '/?from=bookmark#math/upload'
const session = '**/api/session'
const query = '**/math/upload/query'

test('首页与上传深链同时首次打开不闪登录，刷新、返回和重新打开均保留目标', async ({ page, context }) => {
  await context.addInitScript(() => {
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('.login, input[type=password]') ||
            /登录|一键体验/.test(node.textContent ?? ''))) sessionStorage.setItem('loginSeen', 'yes')
        }
      }
    }).observe(document, { childList: true, subtree: true })
  })
  let creates = 0
  context.on('request', request => {
    if (request.url().endsWith('/api/session') && request.method() === 'POST') creates++
  })
  const tab = await context.newPage()
  await Promise.all([page.goto('/'), tab.goto(upload)])
  await expect(page.getByText('上传第一道错题')).toBeVisible({ timeout: 15_000 })
  await expect(tab.getByRole('heading', { name: '上传错题截图' })).toBeVisible()
  await expect(tab).toHaveTitle('笑笑错题本')
  await tab.reload()
  await tab.getByRole('link', { name: /返回历史错题/ }).click()
  await expect(tab).toHaveURL('/?from=bookmark#math')
  await expect(tab.getByRole('heading', { name: '历史错题' })).toBeVisible()
  await tab.goBack()
  await expect(tab).toHaveURL(upload)
  await expect(tab.getByRole('heading', { name: '上传错题截图' })).toBeVisible()
  for (const p of [page, tab]) expect(await p.evaluate(() => sessionStorage.getItem('loginSeen'))).toBeNull()
  await tab.close()
  const reopened = await context.newPage()
  await reopened.goto(upload)
  await expect(reopened.getByRole('heading', { name: '上传错题截图' })).toBeVisible()
  expect(creates).toBe(1)
})

test('初始化与恢复失败停在原地址，手动重试后回到上传页', async ({ page }) => {
  const methods: string[] = []
  let failGet = true, failPost = true
  await page.route(session, route => {
    const method = route.request().method()
    methods.push(method)
    if (method === 'GET' && failGet) return route.fulfill({ status: 503 })
    if (method === 'POST' && failPost) return route.fulfill({ status: 401 })
    return route.continue()
  })
  await page.goto(upload)
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await expect(page.getByRole('alert')).toContainText('笑笑错题本')
  await expect(page).toHaveURL(upload)
  expect(methods).toEqual(['GET'])
  failGet = false
  await retry.click()
  await expect(retry).toBeVisible()
  expect(methods).toEqual(['GET', 'GET', 'POST'])
  failPost = false
  await retry.click()
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  await page.request.delete('/api/session')
  failPost = true
  await page.getByRole('button', { name: '刷新最近上传' }).click()
  await expect(retry).toBeVisible()
  await expect(page).toHaveURL(upload)
  expect(methods).toEqual(['GET', 'GET', 'POST', 'GET', 'POST', 'GET', 'POST'])
  failPost = false
  await retry.click()
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  await expect(page).toHaveURL(upload)
})

test('连续 401 只重读一次，手动重试前不循环', async ({ page }) => {
  let reads = 0
  await page.route(query, route => {
    reads++
    return route.fulfill({ status: 401 })
  })
  await page.goto(upload)
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeVisible()
  await expect(page).toHaveURL(upload)
  expect(reads).toBe(2)
  await page.unroute(query)
  await retry.click()
  await expect(page.getByText('暂无上传记录')).toBeVisible()
})
