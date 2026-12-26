import { expect, test as base, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { isolatedServer } from './isolated-server'

// 截图跨会话共享，每个用例需要自己的空主库。
const test = base.extend<{ server: Awaited<ReturnType<typeof isolatedServer>> }>({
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
test.use({ baseURL: async ({ server }, use) => use(server.url) })

const query = (url: URL) => url.pathname === '/upload/query'
const post = (url: URL) => url.pathname === '/upload'
const cards = (page: Page) => page.locator('.original-grid article')
const pending = (page: Page) => page.getByRole('img', { name: '待上传截图', exact: true })
const save = (page: Page) => page.getByRole('button', { name: '上传并保存' })

async function openUpload(page: Page, url = '/') {
  await page.goto(url)
  await expect(page.getByRole('heading', { name: '上传错题或试卷截图' })).toBeVisible()
}

async function png(page: Page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 40
    c.height = 12
    c.getContext('2d')!.fillText('2+3', 1, 9)
    return c.toDataURL().split(',')[1]
  })
  return { name: '练习.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
}

async function transfer(page: Page, kind: 'drop' | 'paste', names: string[], file: Buffer) {
  await page.evaluate(
    ({ kind, names, bytes }) => {
      const dt = new DataTransfer()
      for (const name of names) dt.items.add(new File([Uint8Array.from(bytes)], name, { type: 'image/png' }))
      if (kind === 'drop')
        document
          .querySelector('.dropzone')!
          .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
      else window.dispatchEvent(new ClipboardEvent('paste', { cancelable: true, clipboardData: dt }))
    },
    { kind, names, bytes: Array.from(file) },
  )
}

declare global {
  interface Window {
    uploadUrls: Record<string, number>
    releaseFirst?: () => void
    staleDone?: boolean
  }
}
async function watchUrls(page: Page) {
  await page.addInitScript(() => {
    window.uploadUrls = {}
    const create = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (file) => {
      const url = create(file)
      window.uploadUrls[url] = file instanceof Blob ? file.size : 0
      return url
    }
    URL.revokeObjectURL = (url) => {
      delete window.uploadUrls[url]
      revoke(url)
    }
  })
}
const urlCount = (page: Page) => page.evaluate(() => Object.keys(window.uploadUrls).length)

test('按钮、拖入和粘贴只预览；无效替换保留，保存写锁与最近六张', async ({ page, baseURL }) => {
  let posts = 0
  const unexpected: string[] = []
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      /^https?:$/.test(url.protocol) &&
      (url.origin !== new URL(baseURL!).origin || url.pathname.startsWith('/api/'))
    ) {
      unexpected.push(url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  await watchUrls(page)
  await openUpload(page)
  await expect(page.locator('.sharing, .lucide-eye')).toHaveCount(0)
  await expect(page.getByText(/所有能打开本页的人|请先遮挡姓名、学校/)).toHaveCount(0)
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  const input = page.getByLabel('错题截图'),
    file = await png(page)
  await page.route(post, async (route) => {
    posts++
    await route.continue()
  })
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /选择图片/ }).click()
  await (await chooser).setFiles(file)
  await expect(pending(page)).toBeVisible()
  const initial = await pending(page).getAttribute('src')
  await transfer(page, 'drop', ['a.png', 'b.png'], file.buffer)
  await expect(page.getByRole('alert')).toContainText('一张')
  await input.setInputFiles({ ...file, buffer: file.buffer.subarray(0, -1) })
  await expect(page.getByRole('alert')).toContainText('损坏')
  const animation = execFileSync(resolve('../backend/.venv/bin/python'), [
    '-I',
    '-c',
    'import sys; from PIL import Image; im=Image.new("RGB",(16,16)); im.save(sys.stdout.buffer,"PNG",save_all=True,append_images=[Image.new("RGB",im.size,"blue")])',
  ])
  await input.setInputFiles({ ...file, buffer: animation })
  await expect(page.getByRole('alert')).toContainText('单帧')
  await input.setInputFiles({ ...file, buffer: Buffer.alloc(16 * 1024 * 1024 + 1) })
  await expect(page.getByRole('alert')).toContainText('16 MiB')
  await input.setInputFiles({ ...file, buffer: Buffer.from('synthetic text') })
  await expect(page.getByRole('alert')).toContainText('JPG 或 PNG')
  await expect(pending(page)).toHaveAttribute('src', initial!)
  await transfer(page, 'drop', ['替换.png'], file.buffer)
  await expect(page.getByRole('heading', { name: '替换.png' })).toBeVisible()
  await page.getByRole('button', { name: '放大待上传截图' }).click()
  await expect(page.getByRole('dialog').locator('img')).toHaveAttribute(
    'src',
    (await page.locator('.attachment img').getAttribute('src'))!,
  )
  await page.getByRole('button', { name: '关闭' }).click()
  await expect(save(page)).toBeEnabled()
  await page.getByRole('button', { name: '移除' }).click()
  expect(await urlCount(page)).toBe(0)
  expect(posts).toBe(0)
  await transfer(page, 'paste', ['粘贴.png'], file.buffer)
  await expect(save(page)).toBeEnabled()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    post,
    async (route) => {
      await gate
      await route.fallback()
    },
    { times: 1 },
  )
  await save(page).evaluate((el) => {
    ;(el as HTMLButtonElement).click()
    ;(el as HTMLButtonElement).click()
  })
  await expect(page.getByRole('button', { name: '保存中…' })).toBeDisabled()
  await expect(input).toBeDisabled()
  await transfer(page, 'paste', ['冻结.png'], file.buffer)
  await expect(page.getByRole('heading', { name: '粘贴.png' })).toBeVisible()
  release()
  await expect(cards(page)).toHaveCount(1)
  expect(posts).toBe(1)
  await expect(page.getByText('上传成功')).toBeVisible()
  await expect(pending(page)).toHaveCount(0)
  await expect(input).toHaveValue('')
  await expect(save(page)).toHaveCount(0)
  for (let i = 2; i <= 7; i++) {
    await input.setInputFiles(file)
    await save(page).click()
    await expect(cards(page).first().locator('strong')).toHaveText(`#${i}`)
    await expect(cards(page)).toHaveCount(Math.min(i, 6))
  }
  expect(await cards(page).locator('strong').allTextContents()).toEqual(['#7', '#6', '#5', '#4', '#3', '#2'])
  const url = await cards(page).first().locator('img').getAttribute('src')
  await page.getByRole('button', { name: '刷新最近上传' }).click()
  await expect(page.getByRole('button', { name: '刷新最近上传' })).toBeEnabled()
  await expect(cards(page).first().locator('img')).not.toHaveAttribute('src', url!)
  expect(posts).toBe(7)
  expect(unexpected).toEqual([])
  expect(await urlCount(page)).toBe(6)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page
      .locator('.original-grid')
      .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
  ).toBe(1)
  await input.setInputFiles(file)
  await save(page).waitFor()
  await expect(pending(page)).toBeVisible()
  await cards(page)
    .first()
    .getByRole('button', { name: /放大截图/ })
    .click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(pending(page)).toBeVisible()
  await page.getByRole('link', { name: '错题本', exact: true }).click()
  await expect.poll(() => urlCount(page)).toBe(0)
})

test('失败、结果不明与已保存后刷新失败分别处理；仅主动重试，401 不自动恢复且保留预览', async ({ page }) => {
  let posts = 0,
    reads = 0
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname
    if (p === '/upload') posts++
    if (p === '/upload/query') reads++
  })
  await watchUrls(page)
  await page.route(query, (r) => r.fulfill({ status: 500, json: { detail: '查询失败' } }), { times: 1 })
  await openUpload(page)
  await expect(page.getByRole('alert')).toHaveText('最近上传加载失败')
  await expect(page.getByText('暂无上传记录')).toHaveCount(0)
  await page.getByLabel('错题截图').setInputFiles(await png(page))
  await page.route(post, (r) => r.fulfill({ status: 422, json: { detail: '图片不完整' } }), { times: 1 })
  await save(page).click()
  await expect(page.getByRole('alert').first()).toHaveText('图片不完整')
  await expect(pending(page)).toBeVisible()
  await expect(save(page)).toBeEnabled()
  await page.route(post, (r) => r.abort('timedout'), { times: 1 })
  await save(page).click()
  await expect(page.getByRole('alert').first()).toContainText('先刷新最近上传核对')
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  expect(posts).toBe(2)
  await page.route(query, (r) => r.fulfill({ status: 500, json: { detail: '查询失败' } }), { times: 1 })
  await save(page).click()
  await expect(page.getByRole('alert')).toHaveText('已保存，最近上传加载失败')
  await expect(pending(page)).toHaveCount(0)
  await expect(save(page)).toHaveCount(0)
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(cards(page)).toHaveCount(1)
  expect(posts).toBe(3)
  expect(reads).toBe(4)
  await page.getByLabel('错题截图').setInputFiles(await png(page))
  await expect(pending(page)).toBeVisible()
  await page.route(query, (r) => r.fulfill({ status: 401, json: { detail: '请重新登录' } }), { times: 1 })
  await page.getByRole('button', { name: '刷新最近上传' }).click()
  await expect(page.getByRole('alert')).toContainText('最近上传加载失败')
  expect(reads).toBe(5)
  await expect(pending(page)).toBeVisible()
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(cards(page)).toHaveCount(1)
  expect([posts, reads]).toEqual([3, 6])
  expect(await urlCount(page)).toBe(2)
})

test('保存后忽略迟到的旧查询；仍在弹层中的图延后释放', async ({ page }) => {
  await watchUrls(page)
  await page.addInitScript(() => {
    const fetchImpl = window.fetch.bind(window)
    let first = true
    window.fetch = async (...args) => {
      if (first && String(args[0]).endsWith('/upload/query')) {
        first = false
        const empty = new FormData()
        empty.set('items', '[]')
        await new Promise<void>((resolve) => {
          window.releaseFirst = resolve
        })
        window.staleDone = true
        return new Response(empty)
      }
      return fetchImpl(...args)
    }
  })
  await openUpload(page)
  await expect(page.getByText('正在加载最近上传…')).toBeVisible()
  await page.getByLabel('错题截图').setInputFiles(await png(page))
  await save(page).click()
  await expect(cards(page)).toHaveCount(1)
  await page.evaluate(() => window.releaseFirst!())
  await expect.poll(() => page.evaluate(() => window.staleDone)).toBe(true)
  await expect(cards(page)).toHaveCount(1)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    query,
    async (r) => {
      await gate
      await r.fulfill({ status: 500, json: { detail: '读取失败' } })
    },
    { times: 1 },
  )
  await page.getByRole('button', { name: '刷新最近上传' }).click()
  await cards(page)
    .first()
    .getByRole('button', { name: /放大截图/ })
    .click()
  release()
  await expect(page.locator('.recent [role=alert]')).toHaveText('最近上传加载失败')
  await expect(cards(page)).toHaveCount(1)
  expect(await urlCount(page)).toBe(1)
  expect(
    await page
      .getByRole('dialog')
      .locator('img')
      .evaluate(async (img: HTMLImageElement) => {
        await img.decode()
        return img.naturalWidth
      }),
  ).toBe(40)
  await page.getByRole('button', { name: '关闭' }).click()
  expect(await urlCount(page)).toBe(1)
  await page.getByRole('link', { name: '练习与考试' }).click()
  await expect.poll(() => urlCount(page)).toBe(0)
})

test('390 窄屏真实放大，横图及长图滚动可达末端', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openUpload(page)
  const input = page.getByLabel('错题截图')
  async function choose(w: number, h: number) {
    const b64 = await page.evaluate(
      ([w, h]) => {
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        c.getContext('2d')!.fillRect(w - 5, h - 5, 5, 5)
        return c.toDataURL().split(',')[1]
      },
      [w, h],
    )
    await input.setInputFiles({
      name: `${w}×${h}.png`,
      mimeType: 'image/png',
      buffer: Buffer.from(b64, 'base64'),
    })
    await expect(save(page)).toBeEnabled()
  }
  await choose(1200, 200)
  await save(page).click()
  await expect(cards(page)).toHaveCount(1)
  await choose(140, 2400)
  const local = await pending(page).getAttribute('src')
  const card = cards(page).locator('img'),
    dlg = page.getByRole('dialog'),
    full = dlg.locator('img')
  const preview = await card.evaluate((im: HTMLImageElement) =>
    Math.min(im.clientWidth, (im.clientHeight * im.naturalWidth) / im.naturalHeight),
  )
  await cards(page)
    .getByRole('button', { name: /放大截图/ })
    .click()
  const fit = (await full.boundingBox())!.width
  console.log('ZOOM fit/card', fit, preview)
  expect(fit).toBeGreaterThanOrEqual(preview)
  await dlg.getByRole('button', { name: '放大原图' }).click()
  const zoom = (await full.boundingBox())!.width
  expect(zoom).toBeGreaterThan(fit)
  expect(zoom).toBeGreaterThanOrEqual(1200)
  const scroll = dlg.getByRole('region', { name: '图片查看区' })
  const right = await scroll.evaluate((el) => {
    el.scrollLeft = el.scrollWidth
    return [el.scrollLeft, el.scrollWidth - el.clientWidth]
  })
  expect(right[0]).toBeGreaterThan(0)
  expect(right[0]).toBe(right[1])
  await dlg.getByRole('button', { name: '关闭' }).click()
  await expect(pending(page)).toHaveAttribute('src', local!)
  await page.getByRole('button', { name: '放大待上传截图' }).click()
  const bottom = await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    return [el.scrollTop, el.scrollHeight - el.clientHeight]
  })
  expect(bottom[0]).toBeGreaterThan(0)
  expect(bottom[0]).toBe(bottom[1])
  await page.keyboard.press('Escape')
  await expect(pending(page)).toHaveAttribute('src', local!)
  console.log('ZOOM zoom/right/bottom', zoom, right, bottom)
})

for (const code of [500, 504])
  test(`写后 ${code} 先核对，未写 HTML 和非法回执不清图不重发`, async ({ page }) => {
    await page.addInitScript((code) => {
      const original = window.fetch.bind(window)
      let first = true
      window.fetch = async (...args) => {
        const reply = await original(...args)
        if (
          first &&
          String(args[0]).endsWith('/upload') &&
          args[1]?.method === 'POST' &&
          reply.status === 201
        ) {
          first = false
          return Response.json({ detail: '截图存储暂不可用，请稍后重试' }, { status: code })
        }
        return reply
      }
    }, code)
    await openUpload(page)
    await expect(page.getByText('暂无上传记录')).toBeVisible()
    let posts = 0,
      reads = 0
    page.on('request', (r) => {
      if (r.method() === 'POST') posts++
      if (new URL(r.url()).pathname === '/upload/query') reads++
    })
    const input = page.getByLabel('错题截图')
    await input.setInputFiles(await png(page))
    await expect(pending(page)).toBeVisible()
    const src = await pending(page).getAttribute('src'),
      alert = page.getByRole('alert'),
      refresh = page.getByRole('button', { name: '刷新最近上传' })
    await save(page).click()
    await expect(alert).toContainText('先刷新最近上传核对')
    expect([posts, reads]).toEqual([1, 0])
    await expect(pending(page)).toHaveAttribute('src', src!)
    await refresh.click()
    await expect(cards(page)).toHaveCount(1)
    expect([posts, reads]).toEqual([1, 1])
    const time = '2026-01-01T00:00:00Z'
    for (const [index, reply] of [
      { status: 200, contentType: 'text/html', body: '<p>test fallback</p>' },
      { status: 201, contentType: 'application/json', body: '{' },
      { status: 201, json: { question_id: 0, create_time: time } },
      { status: 201, json: { question_id: 1.5, create_time: time } },
      { status: 201, json: { question_id: 1, create_time: '2026-02-30T00:00:00Z' } },
      { status: 201, json: { question_id: 1, create_time: null } },
      { status: 502, json: { detail: '网关故障' } },
    ].entries()) {
      await page.route(post, (r) => r.fulfill(reply), { times: 1 })
      await save(page).click()
      await expect(alert).toContainText('先刷新最近上传核对')
      await expect(pending(page)).toHaveAttribute('src', src!)
      await expect(page.getByText('上传成功')).toHaveCount(0)
      expect([posts, reads]).toEqual([2 + index, 1 + index])
      await expect(save(page)).toBeDisabled()
      await refresh.click()
      await expect(save(page)).toBeEnabled()
    }
    await refresh.click()
    await expect(refresh).toBeEnabled()
    await expect(cards(page)).toHaveCount(1)
    expect([posts, reads]).toEqual([8, 9])
    await save(page).click()
    await expect(cards(page)).toHaveCount(2)
    await expect(pending(page)).toHaveCount(0)
    expect([posts, reads]).toEqual([9, 10])
  })

const sample = (kind: string) =>
  execFileSync(
    resolve('../backend/.venv/bin/python'),
    ['-I', resolve('../backend/tests/original_samples.py'), kind],
    { maxBuffer: 2 * 1024 * 1024 },
  )

test('CMYK 恰 2400 万像素可替换保存，查询原字节一致', async ({ page }) => {
  await openUpload(page)
  const input = page.getByLabel('错题截图')
  let posts = 0
  page.on('request', (r) => {
    if (r.method() === 'POST') posts++
  })
  const choose = (kind: string, buffer = sample(kind)) =>
    input.setInputFiles({ name: kind + '.jpg', mimeType: 'image/jpeg', buffer })
  await choose('baseline')
  await expect(pending(page)).toBeVisible()
  const exact = Buffer.alloc(16 * 1024 * 1024)
  sample('baseline').copy(exact)
  await choose('16MiB', exact)
  await expect(page.getByRole('heading', { name: '16MiB.jpg' })).toBeVisible()
  const src = await pending(page).getAttribute('src')
  await choose('over-bytes', Buffer.concat([exact, Buffer.alloc(1)]))
  await expect(page.getByRole('alert')).toContainText('16 MiB')
  await choose('cmyk-over')
  await expect(page.getByRole('alert')).toContainText('2400 万像素')
  await expect(pending(page)).toHaveAttribute('src', src!)
  expect(posts).toBe(0)
  const original = sample('cmyk-limit')
  await choose('cmyk-limit', original)
  await expect(page.getByRole('heading', { name: 'cmyk-limit.jpg' })).toBeVisible({ timeout: 15_000 })
  const dims = await pending(page).evaluate(async (im: HTMLImageElement) => {
    await im.decode()
    return [im.naturalWidth, im.naturalHeight]
  })
  expect(dims).toEqual([6000, 4000])
  expect(posts).toBe(0)
  const saved = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/upload' && r.request().method() === 'POST',
  )
  await save(page).click()
  expect((await saved).status()).toBe(201)
  await expect(cards(page)).toHaveCount(1)
  const result = await cards(page)
    .locator('img')
    .evaluate(async (im: HTMLImageElement) => {
      const blob = await (await fetch(im.src)).blob(),
        reader = new FileReader()
      return new Promise<string>((done, fail) => {
        reader.onload = () => done(String(reader.result).split(',')[1])
        reader.onerror = fail
        reader.readAsDataURL(blob)
      })
    })
  expect(Buffer.from(result, 'base64').equals(original)).toBe(true)
  expect(posts).toBe(1)
  console.log(
    'CMYK original/returned bytes, dimensions',
    original.length,
    Buffer.from(result, 'base64').length,
    dims,
  )
})

test('严格 JPEG 校验预算不足不是格式损坏，保留原图且不发送', async ({ page }) => {
  await openUpload(page)
  const input = page.getByLabel('错题截图')
  let posts = 0
  page.on('request', (r) => {
    if (r.method() === 'POST') posts++
  })
  await input.setInputFiles({ name: '原图.jpg', mimeType: 'image/jpeg', buffer: sample('baseline') })
  await expect(pending(page)).toBeVisible()
  const src = await pending(page).getAttribute('src')
  // For this validation only, give the real worker the accounting budget of a tiny image.
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, options) {
      Worker.prototype.postMessage = send
      send.call(this, { ...message, pixels: 1 }, Array.isArray(options) ? { transfer: options } : options)
    }
  })
  await input.setInputFiles({ name: '预算不足.jpg', mimeType: 'image/jpeg', buffer: sample('cmyk') })
  await expect(page.getByRole('alert')).toContainText('内存不足')
  await expect(page.getByRole('alert')).not.toContainText('损坏')
  await expect(pending(page)).toHaveAttribute('src', src!)
  await input.setInputFiles({ name: '截断.jpg', mimeType: 'image/jpeg', buffer: sample('short-scan') })
  await expect(page.getByRole('alert')).toContainText('损坏')
  await expect(pending(page)).toHaveAttribute('src', src!)
  expect(posts).toBe(0)
})

for (const kind of ['apng-default', 'text-crc'])
  test(`PNG 完整性 ${kind} 不影响待传图`, async ({ page }) => {
    await openUpload(page)
    const input = page.getByLabel('错题截图')
    let posts = 0
    page.on('request', (r) => {
      if (r.method() === 'POST') posts++
    })
    await input.setInputFiles(await png(page))
    await expect(pending(page)).toBeVisible()
    const src = await pending(page).getAttribute('src')
    await input.setInputFiles({ name: kind + '.png', mimeType: 'image/png', buffer: sample(kind) })
    await expect(page.getByRole('alert')).toContainText(kind === 'apng-default' ? '单帧' : '损坏')
    await expect(pending(page)).toHaveAttribute('src', src!)
    expect(posts).toBe(0)
    await save(page).click()
    await expect(cards(page)).toHaveCount(1)
    expect(posts).toBe(1)
    expect(
      await cards(page)
        .locator('img')
        .evaluate(async (im: HTMLImageElement) => {
          await im.decode()
          return im.naturalWidth
        }),
    ).toBe(40)
  })

test('残缺扫描 JPEG 不替换，完整渐进、重启标记、CMYK 及 EXIF 可保存', async ({ page }) => {
  await openUpload(page)
  const input = page.getByLabel('错题截图')
  await input.setInputFiles(await png(page))
  await expect(pending(page)).toBeVisible()
  const src = await pending(page).getAttribute('src')
  let posts = 0
  page.on('request', (r) => {
    if (r.method() === 'POST') posts++
  })
  const jpg = (kind: string) => ({ name: kind + '.jpg', mimeType: 'image/jpeg', buffer: sample(kind) })
  await input.setInputFiles(jpg('short-scan'))
  await expect(page.getByRole('alert')).toContainText('损坏')
  await expect(pending(page)).toHaveAttribute('src', src!)
  expect(posts).toBe(0)
  for (const kind of ['baseline', 'progressive', 'restart', 'cmyk']) {
    await input.setInputFiles(jpg(kind))
    await expect(page.getByRole('heading', { name: kind + '.jpg' })).toBeVisible()
  }
  await save(page).click()
  await expect(cards(page)).toHaveCount(1)
  expect(posts).toBe(1)
})

test('刷新清单时同编号同秒仍取当前文件并释放旧弹层', async ({ page }) => {
  await watchUrls(page)
  let generation = 0,
    release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(query, async (route) => {
    const i = generation++
    const b64 = await page.evaluate(
      (w) => {
        const c = document.createElement('canvas')
        c.width = w
        c.height = w === 670 ? 280 : 190
        return c.toDataURL().split(',')[1]
      },
      i % 2 ? 330 : 670,
    )
    const form = new FormData(),
      create_time = i < 2 ? '2026-01-01T00:00:00Z' : '2026-01-02T00:00:00Z'
    form.append('items', JSON.stringify([{ question_id: 1, image: 'image_1', status: 0, create_time }]))
    form.append('image_1', new Blob([Buffer.from(b64, 'base64')], { type: 'image/png' }), 'sample.png')
    if (i === 1) await gate
    const r = new Response(form)
    await route.fulfill({
      contentType: r.headers.get('content-type')!,
      body: Buffer.from(await r.arrayBuffer()),
    })
  })
  await openUpload(page)
  const img = cards(page).locator('img')
  const size = () =>
    img.evaluate(async (im: HTMLImageElement) => {
      await im.decode()
      return [im.naturalWidth, im.naturalHeight]
    })
  await expect.poll(size).toEqual([670, 280])
  const old = await img.getAttribute('src')
  await page.getByLabel('错题截图').setInputFiles(await png(page))
  await expect(pending(page)).toBeVisible()
  const local = await pending(page).getAttribute('src'),
    refresh = page.getByRole('button', { name: '刷新最近上传' })
  await refresh.click()
  await cards(page)
    .getByRole('button', { name: /放大截图/ })
    .click()
  release()
  await expect.poll(size).toEqual([330, 190])
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate((u) => u! in window.uploadUrls, old)).toBe(false)
  await expect(pending(page)).toHaveAttribute('src', local!)
  const second = await img.getAttribute('src')
  await refresh.click()
  await expect.poll(size).toEqual([670, 280])
  await expect(cards(page).locator('time')).toHaveAttribute('datetime', '2026-01-02T00:00:00Z')
  expect(await page.evaluate((u) => u! in window.uploadUrls, second)).toBe(false)
  await expect(pending(page)).toHaveAttribute('src', local!)
})

test('不同浏览器共享原图，重启后无 Cookie 回看', async ({ page, browser, server }) => {
  await openUpload(page)
  const file = await png(page)
  await page.getByLabel('错题截图').setInputFiles(file)
  await save(page).click()
  await expect(cards(page)).toHaveCount(1)
  const other = await browser.newPage()
  try {
    await openUpload(other, server.url + '/')
    await expect(cards(other)).toHaveCount(1)
    const bytes = await cards(other)
      .locator('img')
      .evaluate(async (im: HTMLImageElement) =>
        Array.from(new Uint8Array(await (await fetch(im.src)).arrayBuffer())),
      )
    expect(Buffer.from(bytes)).toEqual(file.buffer)
  } finally {
    await other.close()
  }
  await server.restart()
  const recovered = page.waitForResponse((r) => new URL(r.url()).pathname === '/upload/query' && r.ok())
  await page.getByRole('button', { name: '刷新最近上传' }).click()
  await recovered
  await expect(cards(page)).toHaveCount(1)
  await page.context().clearCookies()
  await page.reload()
  await expect(cards(page)).toHaveCount(1)
})

test('Vite 同源代理截图保存与 multipart 回看', async ({ page, baseURL, server }) => {
  const { createServer } = await import('vite')
  const previous = process.env.BACKEND_PORT
  process.env.BACKEND_PORT = new URL(baseURL!).port
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  try {
    await vite.listen()
    const url = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}/`
    const denied = await page.request.get(baseURL + '/upload/query', {
      headers: { Origin: new URL(url).origin, 'X-Xiaoxiao-Request': '1' },
    })
    expect(denied.status()).toBe(403)
    await server.restart(Number(new URL(url).port))
    await openUpload(page, url)
    await expect(page.getByText('暂无上传记录')).toBeVisible()
    const file = await png(page)
    await page.getByLabel('错题截图').setInputFiles(file)
    await checkBoundary(page, url, file)
    const response = page.waitForResponse(url + 'upload')
    await save(page).click()
    expect((await response).status()).toBe(201)
    await expect(cards(page)).toHaveCount(1)
    const bytes = await cards(page)
      .locator('img')
      .evaluate(async (img: HTMLImageElement) =>
        Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer())),
      )
    expect(Buffer.from(bytes)).toEqual(file.buffer)
  } finally {
    await vite.close()
    if (previous === undefined) delete process.env.BACKEND_PORT
    else process.env.BACKEND_PORT = previous
  }
})

test('近 3×16 MiB 真图在窄屏完整解码、复用及释放，输出本次采样', async ({
  page,
  browser,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'CDP 采样仅适用于 Chromium')
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'xingya-large-synthetic-'))
  const debug = await page.context().newCDPSession(page)
  const system = await browser.newBrowserCDPSession()
  async function memory() {
    const heap = await debug.send('Runtime.getHeapUsage')
    const renderers = (await system.send('SystemInfo.getProcessInfo')).processInfo.filter(
      (p) => p.type === 'renderer',
    )
    const rssKiB =
      process.platform === 'darwin' && renderers.length
        ? execFileSync('ps', ['-o', 'rss=', '-p', renderers.map((p) => p.id).join(',')], { encoding: 'utf8' })
            .trim()
            .split(/\s+/)
            .reduce((s, n) => s + Number(n), 0)
        : null
    return { jsHeapBytes: heap.usedSize, rendererRssKiB: rssKiB }
  }
  try {
    execFileSync(resolve('../backend/.venv/bin/python'), [
      '-I',
      '-c',
      [
        'import pathlib, sys',
        'from PIL import Image, ImageDraw',
        'for i in range(1,4):',
        ' im=Image.new("RGB",(2400,2320),"white")',
        ' d=ImageDraw.Draw(im)',
        ' for row in range(5): d.text((100,160+row*430),f"{i}.{row+1}   {i*5} + {row*7} = ?",font_size=112,fill="navy")',
        ' im.save(pathlib.Path(sys.argv[1])/f"{i}.png", compress_level=0)',
      ].join('\n'),
      dir,
    ])
    await watchUrls(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await openUpload(page)
    await expect(page.getByText('暂无上传记录')).toBeVisible()
    const baseline = await memory()
    for (let i = 1; i <= 3; i++) {
      await page.getByLabel('错题截图').setInputFiles(join(dir, `${i}.png`))
      await save(page).click()
      await expect(cards(page)).toHaveCount(i)
    }
    await debug.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(cards(page)).toHaveCount(3)
    const metrics = await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.original-grid img'))
      await Promise.all(imgs.map((im) => im.decode()))
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const timing = performance
        .getEntriesByType('resource')
        .find((e) => e.name.endsWith('/upload/query')) as PerformanceResourceTiming
      return {
        sinceNavigationMs: Math.round(performance.now()),
        queryMs: Math.round(timing.duration),
        queryBodyBytes: timing.encodedBodySize,
        blobSizes: Object.values(window.uploadUrls),
        widths: imgs.map((im) => im.naturalWidth),
        fits: imgs.map((im) => getComputedStyle(im).objectFit),
        columns: getComputedStyle(document.querySelector('.original-grid')!).gridTemplateColumns.split(' ')
          .length,
        layoutWidth: document.documentElement.scrollWidth,
      }
    })
    expect(metrics.widths).toEqual([2400, 2400, 2400])
    expect(metrics.fits).toEqual(['contain', 'contain', 'contain'])
    expect(metrics.columns).toBe(1)
    expect(metrics.layoutWidth).toBe(390)
    for (const n of metrics.blobSizes) {
      expect(n).toBeGreaterThan(15.9 * 1024 * 1024)
      expect(n).toBeLessThanOrEqual(16 * 1024 * 1024)
    }
    const loaded = await memory()
    await cards(page)
      .first()
      .getByRole('button', { name: /放大截图/ })
      .click()
    expect(await urlCount(page)).toBe(3)
    await page.keyboard.press('Escape')
    await page.screenshot({ path: info.outputPath('originals-narrow.png'), fullPage: true })
    await page.setViewportSize({ width: 1280, height: 900 })
    expect(
      await page
        .locator('.original-grid')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
    ).toBe(2)
    await page.screenshot({ path: info.outputPath('originals-desktop.png'), fullPage: true })
    await page.getByRole('link', { name: '错题本', exact: true }).click()
    await expect.poll(() => urlCount(page)).toBe(0)
    await debug.send('HeapProfiler.collectGarbage')
    console.log(
      'ORIGINALS',
      JSON.stringify({
        chrome: browser.version(),
        cpuThrottle: 4,
        metrics,
        baseline,
        loaded,
        afterExitGC: await memory(),
      }),
    )
  } finally {
    await debug.detach()
    await system.detach()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('四菜单仅上传页请求原图，刷新、前进后退及旧地址保留 search', async ({ page, baseURL }) => {
  const network: string[] = []
  const api: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!url.protocol.startsWith('http')) return
    network.push(url.href)
    if (url.origin !== baseURL || ['fetch', 'xhr'].includes(request.resourceType()))
      api.push(request.method() + ' ' + url.pathname)
  })
  await page.setViewportSize({ width: 1360, height: 900 })
  await openUpload(page, '/?from=bookmark')
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  expect(api).toEqual(['GET /upload/query'])
  const nav = page.getByRole('navigation')
  await expect(nav.getByRole('link')).toHaveText(['上传错题', '错题本', '练习与考试', '家长总结'])
  await expect(page.locator('body')).not.toContainText(
    /个人信息资料|登录|错题总数|待订正|试用示例|同学|重置演示/,
  )
  expect(await page.context().cookies()).toHaveLength(0)
  const gap = await page
    .locator('.hero')
    .evaluate(
      (hero) =>
        hero.getBoundingClientRect().top - document.querySelector('header')!.getBoundingClientRect().bottom,
    )
  expect(gap).toBe(28)
  for (const [selector, width, height] of [
    ['header', 1360, 64],
    ['.hero', 532, 126],
    ['.composer', 532, 780],
    ['.recent', 532, 780],
  ] as const) {
    const box = await page.locator(selector).boundingBox()
    expect(box?.width).toBe(width)
    expect(box?.height).toBe(height)
  }
  network.length = 0
  for (const [hash, title] of [
    ['mistakes', '错题本'],
    ['practice', '练习与考试'],
    ['summary', '家长总结'],
  ]) {
    await nav.getByText(title).click()
    await expect(page).toHaveURL('/?from=bookmark#' + hash)
    await expect(nav.locator('[aria-current=page]')).toHaveText(title)
    await expect(page.getByText('暂未开放')).toBeVisible()
    await expect(page.getByRole('heading')).toHaveText(title)
  }
  await page.goBack()
  await expect(page.getByRole('heading')).toHaveText('练习与考试')
  await page.goForward()
  await expect(page.getByRole('heading')).toHaveText('家长总结')
  expect(network).toEqual([])
  await page.reload()
  await expect(page.getByText('暂未开放')).toBeVisible()
  expect(api).toEqual(['GET /upload/query'])
  await page.getByRole('link', { name: '笑笑错题本' }).click()
  await expect(page).toHaveURL('/?from=bookmark#upload')
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  await page.goBack()
  await expect(page.getByText('暂未开放')).toBeVisible()
  await page.goForward()
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  expect(api).toEqual(Array(3).fill('GET /upload/query'))
  for (const hash of [
    'math/upload',
    'math',
    'chinese',
    'english',
    'math/paper/' + 'a'.repeat(32),
    'math/question/' + 'b'.repeat(32),
    'bad',
  ]) {
    await page.goto('/?from=bookmark#' + hash)
    await page.reload()
    await expect(page.getByText('暂无上传记录')).toBeVisible()
    await expect(nav.locator('[aria-current=page]')).toHaveText('上传错题')
    await expect(page).toHaveURL('/?from=bookmark#' + hash)
  }
  expect(api).toEqual(Array(10).fill('GET /upload/query'))
})

test('三种方式共用待传图，键盘放大关闭恢复焦点，浏览器不带 Cookie', async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'old', value: 'ignored', url: baseURL! }])
  const calls: string[] = []
  const cookies: string[] = []
  await page.route(
    (url) => query(url) || post(url),
    async (route) => {
      const r = route.request()
      const headers = await r.allHeaders()
      if (headers.cookie) cookies.push(headers.cookie)
      calls.push([r.method(), new URL(r.url()).pathname, headers['x-xiaoxiao-request']].join(' '))
      await route.continue()
    },
  )
  await page.setViewportSize({ width: 320, height: 680 })
  await openUpload(page)
  await expect(page.getByText('暂无上传记录')).toBeVisible()
  const file = await png(page)
  await page.getByRole('button', { name: /试卷截图/ }).click()
  await expect(page.getByText('试卷截图暂未开放')).toBeVisible()
  await transfer(page, 'paste', [file.name], file.buffer)
  await expect(pending(page)).toHaveCount(0)
  await page.getByText('返回错题截图').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.getByLabel('错题截图').setInputFiles(file)
  await expect(pending(page)).toBeVisible()
  await page.getByRole('button', { name: /试卷截图/ }).click()
  await page.getByRole('button', { name: '错题截图', exact: true }).click()
  const preview = page.getByRole('button', { name: '放大待上传截图' })
  await preview.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview).toBeFocused()
  await page.getByText('移除').click()
  await transfer(page, 'paste', [file.name], file.buffer)
  await expect(pending(page)).toBeVisible()
  expect(calls).toEqual(['GET /upload/query 1'])
  await save(page).click()
  await expect(cards(page)).toHaveCount(1)
  expect(calls).toEqual(['GET /upload/query 1', 'POST /upload 1', 'GET /upload/query 1'])
  expect(cookies).toEqual([])
})

test('从其他站点发起图片、表单及带标记头的预检不能读写', async ({ page, baseURL }) => {
  const source = baseURL!.replace('127.0.0.1', 'localhost')
  await page.goto(source + '/#summary')
  await expect(page.getByText('暂未开放')).toBeVisible()
  const image = page.waitForRequest((r) => query(new URL(r.url())))
  const write = page.waitForRequest((r) => post(new URL(r.url())))
  const file = await png(page)
  await page.evaluate(
    ({ target, data }) => {
      const img = new Image()
      img.src = target + '/upload/query'
      document.body.append(img)
      const frame = document.createElement('iframe')
      frame.name = 'result'
      document.body.append(frame)
      const form = document.createElement('form')
      form.target = frame.name
      form.method = 'post'
      form.action = target + '/upload'
      form.enctype = 'multipart/form-data'
      const field = document.createElement('input')
      field.type = 'file'
      field.name = 'image'
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(data)], 'synthetic.png', { type: 'image/png' }))
      field.files = transfer.files
      form.append(field)
      document.body.append(form)
      form.submit()
    },
    { target: baseURL!, data: Array.from(file.buffer) },
  )
  for (const request of await Promise.all([image, write])) {
    const response = await request.response()
    // Chromium 的 CORP 拦截会让脚本拿不到网络层的 403。
    if (response) expect(response.status()).toBe(403)
    else expect(request.failure()?.errorText).toContain('BLOCKED')
  }
  expect(
    await page.evaluate(
      async (target) =>
        fetch(target + '/upload/query', { headers: { 'X-Xiaoxiao-Request': '1' } }).then(
          () => true,
          () => false,
        ),
      baseURL!,
    ),
  ).toBe(false)
  await openUpload(page)
  await expect(page.getByText('暂无上传记录')).toBeVisible()
})

async function checkBoundary(page: Page, url: string, image: Awaited<ReturnType<typeof png>>) {
  const headers = { 'X-Xiaoxiao-Request': '1', Origin: new URL(url).origin }
  for (const path of ['math/upload', 'api/session', 'upload/']) {
    const r = await page.request.post(url + path, { headers, multipart: { image }, maxRedirects: 0 })
    expect([404, 405]).toContain(r.status())
    expect(r.headers().location).toBeUndefined()
  }
  for (const path of [
    'math/upload/query',
    'api/session',
    'api/subjects/math/mistakes',
    'upload/query/',
    'vision.sqlite3',
  ]) {
    const r = await page.request.get(url + path, { headers, maxRedirects: 0 })
    expect(r.status()).toBe(404)
    expect(r.headers().location).toBeUndefined()
  }
  const cases: Record<string, string>[] = [
    { Origin: 'null' },
    { Origin: 'https://example.org' },
    { 'Sec-Fetch-Site': 'same-site' },
    { 'X-Xiaoxiao-Request': '0' },
  ]
  for (const bad of cases) {
    const r = await page.request.post(url + 'upload', {
      headers: { ...headers, ...bad },
      multipart: { image },
      maxRedirects: 0,
    })
    expect(r.status()).toBe(403)
    expect(r.headers()['cache-control']).toBe('private, no-store')
    expect(r.headers()['access-control-allow-origin']).toBeUndefined()
  }
  const forged = await page.request.get(url + 'upload/query', {
    headers: { ...headers, Host: 'bad.localhost:18765' },
  })
  expect(forged.status()).toBe(403)
  expect(forged.headers()['cache-control']).toBe('private, no-store')
  const preflight = await page.request.fetch(url + 'upload', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://example.org',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'X-Xiaoxiao-Request',
    },
  })
  expect([403, 405]).toContain(preflight.status())
  expect(preflight.headers()['access-control-allow-origin']).toBeUndefined()
  const read = await page.request.get(url + 'upload/query', { headers: { 'X-Xiaoxiao-Request': '1' } })
  expect(read.status()).toBe(200)
  expect(read.headers()['content-type']).toMatch(/^multipart\/form-data;/)
  expect(read.headers()['set-cookie']).toBeUndefined()
  expect((await read.body()).toString()).toContain('\r\n[]\r\n')
}

test('生产静态服务无旧接口、别名、跨源及副作用', async ({ page, baseURL }) => {
  const r = await page.goto('/')
  expect(r?.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  await checkBoundary(page, baseURL! + '/', await png(page))
})
