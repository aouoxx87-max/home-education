import { expect, test, type Page } from '@playwright/test'

const query = '**/math/upload/query', post = '**/math/upload'
const cards = (page: Page) => page.locator('.original-grid article')
const pending = (page: Page) => page.getByRole('img', { name: '待上传截图', exact: true })
const save = (page: Page) => page.getByRole('button', {name: '上传并保存'})

async function login(page: Page, url = '/') {
  await page.goto(url + '#math/upload')
  await page.getByRole('button', {name: '一键体验'}).click()
  await expect(page.getByRole('heading', {name: '上传错题截图'})).toBeVisible()
}

async function png(page: Page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 12
    c.getContext('2d')!.fillText('2+3', 1, 9)
    return c.toDataURL().split(',')[1]
  })
  return {name: '练习.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64')}
}

async function transfer(page: Page, kind: 'drop' | 'paste', names: string[], file: Buffer) {
  await page.evaluate(({kind, names, bytes}) => {
    const dt = new DataTransfer()
    for (const name of names) dt.items.add(new File([Uint8Array.from(bytes)], name, {type:'image/png'}))
    if (kind === 'drop') document.querySelector('.dropzone')!.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer:dt}))
    else window.dispatchEvent(new ClipboardEvent('paste', {cancelable:true, clipboardData:dt}))
  }, {kind, names, bytes: Array.from(file)})
}

declare global { interface Window { uploadUrls: Record<string, number>; releaseFirst?: () => void; staleDone?: boolean } }
async function watchUrls(page: Page) {
  await page.addInitScript(() => {
    window.uploadUrls = {}
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = file => {
      const url = create(file); window.uploadUrls[url] = file instanceof Blob ? file.size : 0; return url
    }
    URL.revokeObjectURL = url => { delete window.uploadUrls[url]; revoke(url) }
  })
}
const urlCount = (page: Page) => page.evaluate(() => Object.keys(window.uploadUrls).length)

test('按钮、拖入和粘贴只预览；无效替换保留，保存写锁与最近三张', async ({page, baseURL}) => {
  let posts = 0
  const unexpected: string[] = []
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (/^https?:$/.test(url.protocol) && (url.origin !== new URL(baseURL!).origin || url.pathname.startsWith('/api/subjects/'))) {
      unexpected.push(url.pathname); return route.abort()
    }
    return route.continue()
  })
  await watchUrls(page); await login(page)
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  const input = page.getByLabel('错题截图'), file = await png(page)
  await page.route(post, async route => { posts++; await route.continue() })
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name:/选择图片/ }).click()
  await (await chooser).setFiles(file)
  await expect(pending(page)).toBeVisible()
  const initial = await pending(page).getAttribute('src')
  await transfer(page, 'drop', ['a.png', 'b.png'], file.buffer)
  await expect(page.getByRole('alert')).toContainText('一张')
  await input.setInputFiles({...file, buffer:file.buffer.subarray(0, 14)})
  await expect(page.getByRole('alert')).toContainText('损坏')
  await input.setInputFiles({...file, buffer:Buffer.alloc(16 * 1024 * 1024 + 1)})
  await expect(page.getByRole('alert')).toContainText('16 MiB')
  await input.setInputFiles({...file, buffer:Buffer.from('synthetic text')})
  await expect(page.getByRole('alert')).toContainText('JPG 或 PNG')
  await expect(pending(page)).toHaveAttribute('src', initial!)
  await transfer(page, 'drop', ['替换.png'], file.buffer)
  await expect(page.getByRole('heading',{name:'替换.png'})).toBeVisible()
  await page.getByRole('button',{name:'放大待上传截图'}).click()
  await expect(page.getByRole('dialog').locator('img')).toHaveAttribute('src', (await page.locator('.attachment img').getAttribute('src'))!)
  await page.getByRole('button',{name:'关闭'}).click(); await expect(save(page)).toBeEnabled()
  await page.getByRole('button',{name:'移除'}).click()
  expect(await urlCount(page)).toBe(0); expect(posts).toBe(0)
  await transfer(page, 'paste', ['粘贴.png'], file.buffer)
  await expect(save(page)).toBeEnabled()
  let release!: () => void
  const gate = new Promise<void>(resolve => {release = resolve})
  await page.route(post, async route => { await gate; await route.fallback() }, {times:1})
  await save(page).evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
  await expect(page.getByRole('button',{name:'保存中…'})).toBeDisabled()
  await expect(input).toBeDisabled(); await transfer(page, 'paste', ['冻结.png'], file.buffer)
  await expect(page.getByRole('heading',{name:'粘贴.png'})).toBeVisible(); release()
  await expect(cards(page)).toHaveCount(1); expect(posts).toBe(1)
  await expect(page.getByText('上传成功')).toBeVisible(); await expect(pending(page)).toHaveCount(0)
  await expect(input).toHaveValue(''); await expect(save(page)).toBeDisabled()
  for (let i = 2; i <= 4; i++) {
    await input.setInputFiles(file); await save(page).click()
    await expect(cards(page).first().locator('strong')).toHaveText(`编号 ${i}`)
    await expect(cards(page)).toHaveCount(Math.min(i, 3))
  }
  expect(await cards(page).locator('strong').allTextContents()).toEqual(['编号 4', '编号 3', '编号 2'])
  const url = await cards(page).first().locator('img').getAttribute('src')
  await page.getByRole('button',{name:'刷新最近上传'}).click()
  await expect(page.getByRole('button',{name:'刷新最近上传'})).toBeEnabled()
  await expect(cards(page).first().locator('img')).toHaveAttribute('src', url!)
  expect(posts).toBe(4); expect(unexpected).toEqual([]); expect(await urlCount(page)).toBe(3)
  await page.setViewportSize({width:390,height:844})
  expect(await page.locator('.original-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1)
  await input.setInputFiles(file); await save(page).waitFor(); await expect(pending(page)).toBeVisible()
  await cards(page).first().getByRole('button').click(); await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(pending(page)).toBeVisible()
  await page.getByRole('link',{name:/返回历史错题/}).click(); await expect.poll(() => urlCount(page)).toBe(0)
})

test('失败、结果不明与已保存后刷新失败分别处理；仅主动重试，401 释放私有图', async ({page}) => {
  let posts = 0, reads = 0
  page.on('request', r => {const p = new URL(r.url()).pathname; if (p === '/math/upload') posts++; if (p.endsWith('/upload/query')) reads++})
  await watchUrls(page)
  await page.route(query, r => r.fulfill({status:500,json:{detail:'查询失败'}}), {times:1})
  await login(page); await expect(page.getByRole('alert')).toHaveText('最近上传加载失败')
  await expect(page.getByText('暂无上传记录')).toHaveCount(0)
  await page.getByLabel('错题截图').setInputFiles(await png(page))
  await page.route(post, r => r.fulfill({status:500,json:{detail:'存储失败'}}), {times:1})
  await save(page).click(); await expect(page.getByRole('alert').first()).toHaveText('存储失败')
  await expect(pending(page)).toBeVisible(); await expect(save(page)).toBeEnabled()
  await page.route(post, r => r.abort('timedout'), {times:1}); await save(page).click()
  await expect(page.getByRole('alert').first()).toContainText('先刷新最近上传核对')
  await page.getByRole('button',{name:'重新加载'}).click(); await expect(page.getByText('暂无上传记录')).toBeVisible(); expect(posts).toBe(2)
  await page.route(query, r => r.fulfill({status:500,json:{detail:'查询失败'}}), {times:1})
  await save(page).click(); await expect(page.getByRole('alert')).toHaveText('已保存，最近上传加载失败')
  await expect(pending(page)).toHaveCount(0); await expect(save(page)).toBeDisabled()
  await page.getByRole('button',{name:'重新加载'}).click(); await expect(cards(page)).toHaveCount(1)
  expect(posts).toBe(3); expect(reads).toBe(4)
  await page.getByLabel('错题截图').setInputFiles(await png(page)); await expect(pending(page)).toBeVisible()
  await page.route(query, r => r.fulfill({status:401,json:{detail:'请重新登录'}}), {times:1})
  await page.getByRole('button',{name:'刷新最近上传'}).click()
  await expect(page.getByText('登录已过期，请重新登录')).toBeVisible(); expect(await urlCount(page)).toBe(0)
})

test('保存后忽略迟到的旧查询；仍在弹层中的图延后释放', async ({page}) => {
  await watchUrls(page)
  await page.addInitScript(() => {
    const fetchImpl = window.fetch.bind(window)
    let first = true
    window.fetch = async (...args) => {
      if (first && String(args[0]).endsWith('/upload/query')) {
        first = false
        const empty = new FormData(); empty.set('items','[]')
        await new Promise<void>(resolve => {window.releaseFirst = resolve})
        window.staleDone = true
        return new Response(empty)
      }
      return fetchImpl(...args)
    }
  })
  await login(page); await expect(page.getByText('正在加载最近上传…')).toBeVisible()
  await page.getByLabel('错题截图').setInputFiles(await png(page)); await save(page).click()
  await expect(cards(page)).toHaveCount(1); await page.evaluate(() => window.releaseFirst!())
  await expect.poll(() => page.evaluate(() => window.staleDone)).toBe(true)
  await expect(cards(page)).toHaveCount(1)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(query, async r => {await gate; await r.fulfill({status:500,json:{detail:'读取失败'}})}, {times:1})
  await page.getByRole('button',{name:'刷新最近上传'}).click(); await cards(page).first().getByRole('button').click(); release()
  await expect(cards(page)).toHaveCount(0)
  expect(await urlCount(page)).toBe(1)
  expect(await page.getByRole('dialog').locator('img').evaluate(async (img: HTMLImageElement) => {await img.decode(); return img.naturalWidth})).toBe(40)
  await page.getByRole('button',{name:'关闭'}).click(); expect(await urlCount(page)).toBe(0)
})
