import { expect, type Page, type Route, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from './fixtures'
import type { Target } from '../src/api/multi'

const empty = '没有识别出有效题目，本次未入库'
const retry = '可能再次计费，仍要重试'
const version = 'a'.repeat(64)
const question = {
  id: 21, origin_id: 7, difficulty_stars: null, tags: '', svg: null, question_text: '题目 A',
  answer_text: '', analysis: '合成解析', user_prompt: '', prompt_source: 'empty', figure_version: version,
  review_status: 'reviewing', review_revision: 7, record_text: '', content_version: version, svg_animation: null,
}

/** 仅从浏览器空画布生成夹具，不读取桌面图片。 */
async function png(page: Page) {
  return Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 16
    return canvas.toDataURL().split(',')[1]
  }), 'base64')
}

/** 同一调用栈的两次按钮触发检验同步锁，而非依赖重渲染后 disabled。 */
async function doubleClick(button: Locator) {
  await expect(button).toBeEnabled()
  await button.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click() })
}

/** 读取实际发送的 multipart item，而不是根据请求抵达顺序推测题号。 */
async function sentItem(route: Route): Promise<Target> {
  const request = route.request()
  const body = new Response(new Uint8Array(request.postDataBuffer()!), { headers: request.headers() })
  return JSON.parse(String((await body.formData()).get('item')))
}

/** 只上传合成图到夹具的独立临时库，所有收费 POST 在浏览器侧拦截。 */
async function seedSingle(page: Page, origin: string) {
  const saved = await page.request.post('/upload', { multipart: { image: {
    name: 'synthetic.png', mimeType: 'image/png', buffer: await png(page),
  } }, headers: { Origin: origin, 'X-Xiaoxiao-Request': '1' } })
  expect(saved.status()).toBe(201)
  return (await saved.json()).question_id as number
}

for (const status of [403, 409]) test(`审核 ${status} 保留 A 的草稿和双编号`, async ({ page }) => {
  await page.route('**/question/query?origin_id=7', r => r.fulfill({ json: question }))
  const bodies: unknown[] = []
  await page.route('**/question/save', r => {
    bodies.push(r.request().postDataJSON())
    return r.fulfill({ status, json: { detail: '拒绝' } })
  })
  await page.goto('/#review?origin_id=7')
  await page.getByRole('button', { name: '编辑题目', exact: true }).click()
  await page.getByRole('textbox', { name: '题目原文' }).fill('旧页草稿')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('重新打开审核页')
  await expect(page.getByRole('textbox', { name: '题目原文' })).toHaveValue('旧页草稿')
  expect(bodies).toEqual([{ id: 21, origin_id: 7, tags: '', question_text: '旧页草稿', answer_text: '', analysis: '合成解析' }])
})

for (const expires of [false, true]) test(`五秒撤销：${expires ? '到期消失' : '到期前仍用原回执版本'}`, async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  let writes = 0, reads = 0, detailReads = 0
  await page.route('**/question/query?origin_id=7', r => {
    detailReads++
    return r.fulfill({ json: question })
  })
  await page.route('**/notebook/list?*', r => {
    reads++
    const counts = { total: 1, pending: 0, reviewing: writes ? 0 : 1, mastered: writes ? 1 : 0 }
    const card = { ...question, review_status: writes ? 'mastered' : 'reviewing', review_revision: writes ? 10 : undefined,
      tags: [], create_time: '2026-01-01T00:00:00Z', subject: '数学' }
    return r.fulfill({ json: { items: [card], counts, tags: [], scope_total: 1, total: 1 } })
  })
  const requests: unknown[] = []
  await page.route('**/notebook/review', r => {
    const body = r.request().postDataJSON()
    requests.push(body)
    return ++writes === 1 ? r.fulfill({ json: { ...body, review_revision: 8 } }) :
      r.fulfill({ status: 409, json: { detail: '冲突', review_status: 'mastered', review_revision: 10 } })
  })
  await page.goto('/#mistakes?subject=')
  const mark = page.getByRole('button', { name: '标熟', exact: true })
  await expect(mark).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await mark.dispatchEvent('click')
  await expect(page.getByRole('button', { name: '再复习' })).toBeVisible()
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  await expect(undo).toBeEnabled()
  await page.clock.runFor(4999)
  await expect(undo).toBeEnabled()
  if (expires) {
    await page.clock.runFor(1)
    await expect(undo).toHaveCount(0)
    expect(requests).toHaveLength(1)
    return
  }
  await undo.dispatchEvent('click')
  await expect(page.getByText('复习状态已变化，正在刷新')).toBeVisible()
  await expect.poll(() => reads).toBeGreaterThanOrEqual(3)
  expect(detailReads).toBeGreaterThan(0)
  expect(requests).toEqual([
    { id: 21, from_status: 'reviewing', to_status: 'mastered', review_revision: 7 },
    { id: 21, from_status: 'mastered', to_status: 'reviewing', review_revision: 8 },
  ])
})

for (const scenario of ['直接入库', '504迟到成功', '504复位', '断网复位', '断网查失败', '最近六张外', '空题', '其他502']) {
  test(`单图：${scenario}，不自动重发`, async ({ page, baseURL }) => {
    const question_id = await seedSingle(page, baseURL!)
    let posts = 0, reads = 0
    await page.route('**/upload/identify?*', route => {
      posts++
      if (scenario === '直接入库') return route.fulfill({ json: { question_id, status: 2 } })
      if (scenario.startsWith('断网') && posts === 1) return route.abort()
      return route.fulfill({ status: scenario === '空题' || scenario === '其他502' || posts > 1 ? 502 : 504,
        json: { detail: scenario === '空题' || posts > 1 ? empty : '上游故障' } })
    })
    if (scenario === '最近六张外') {
      // 对账后重读完整清单，不再伪造题卡；仅按编号展示需明确同意的重试入口。
      await page.route('**/upload/query', r => reads ? r.fulfill({
        contentType: 'multipart/form-data; boundary=mock',
        body: '--mock\r\nContent-Disposition: form-data; name="items"\r\n\r\n[]\r\n--mock--\r\n',
      }) : r.continue())
    }
    await page.route('**/upload/query?status_only=1', route => {
      reads++
      if (scenario === '断网查失败') return route.abort()
      return route.fulfill({ json: scenario === '最近六张外' ? [] : [{ question_id, type: 'single',
        status: scenario === '504迟到成功' ? (reads === 1 ? 1 : 2) : 0 }] })
    })
    await page.goto('/#upload')
    await doubleClick(page.getByRole('button', { name: '题目识别', exact: true }))
    if (scenario === '空题') {
      await expect(page.getByText(empty)).toBeVisible()
    } else if (scenario === '504迟到成功' || scenario === '直接入库') {
      await expect(page.getByRole('button', { name: '题目审核' })).toBeVisible()
      if (scenario === '504迟到成功') expect(reads).toBeGreaterThanOrEqual(2)
      expect(await page.evaluate(() => sessionStorage.getItem('xiaoxiao:unsettled-originals'))).toBeNull()
    } else {
      const reason = scenario === '最近六张外' ? '已离开最近六张，结果未知' : scenario === '断网查失败' ? '状态查询失败，识别结果未知' : '本机未完成识别，上游可能已计费'
      await expect(page.getByText(reason, { exact: false })).toBeVisible()
      if (scenario === '最近六张外') await expect(page.locator('.original-grid article')).toHaveCount(0)
      await expect(page.getByRole('button', { name: retry })).toBeVisible()
      await expect(page.getByText(empty)).toHaveCount(0)
      expect(reads).toBeGreaterThan(0)
    }
    expect(posts).toBe(1)
    if (['504复位', '断网查失败', '断网复位'].includes(scenario)) {
      const before = reads
      await page.reload()
      await expect.poll(() => reads).toBeGreaterThan(before)
      const again = page.getByRole('button', { name: retry })
      await expect(again).toBeEnabled()
      expect(posts).toBe(1)
      if (scenario === '504复位') {
        await page.getByRole('button', { name: '删除题卡', exact: true }).click()
        await expect(page.locator('.original-grid article')).toHaveCount(0)
        expect(await page.evaluate(() => sessionStorage.getItem('xiaoxiao:unsettled-originals'))).toBeNull()
        expect(posts).toBe(1)
      }
      if (scenario === '断网复位') {
        await doubleClick(again)
        await expect(page.getByText(/较早提交尚未核清/)).toBeVisible()
        await page.reload()
        await expect(again).toBeEnabled()
        expect(posts).toBe(2) // 新的明确空题没有清掉较早的不明提交。
      }
    }
  })
}

test('会话标记不能写入则不启动收费操作', async ({ page, baseURL }) => {
  await seedSingle(page, baseURL!)
  let posts = 0
  await page.route('**/upload/identify?*', r => { posts++; return r.abort() })
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'xiaoxiao:unsettled-originals') throw new DOMException('disabled', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await page.goto('/#upload')
  await page.getByRole('button', { name: '题目识别', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('本次未发送')
  expect(posts).toBe(0)
})

test('单卡在途离页再重载，只读恢复至迟到的状态 2', async ({ page, baseURL }) => {
  const question_id = await seedSingle(page, baseURL!)
  let posts = 0, reads = 0, status = 1, release!: () => void
  const held = new Promise<void>(done => { release = done })
  const marker = () => page.evaluate(() => sessionStorage.getItem('xiaoxiao:unsettled-originals'))
  await page.route('**/upload/identify?*', async r => {
    posts++
    await held
    await r.abort().catch(() => {}) // 页面先离开，旧回调不能清标。
  })
  await page.route('**/upload/query?status_only=1', r => {
    reads++
    return r.fulfill({ json: [{ question_id, status, type: 'single' }] })
  })
  await page.goto('/#upload')
  await doubleClick(page.getByRole('button', { name: '题目识别', exact: true }))
  await expect.poll(() => posts).toBe(1)
  expect(await marker()).toBe(JSON.stringify([question_id]))
  await page.goto('/#practice')
  await expect(page.getByText('暂未开放')).toBeVisible()
  release()
  await page.goto('/#upload')
  await expect(page.getByRole('button', { name: '识别中', exact: true })).toBeDisabled()
  const before = reads
  await page.reload()
  await expect.poll(() => reads).toBeGreaterThan(before)
  status = 2
  await expect(page.getByRole('button', { name: '题目审核' })).toBeEnabled()
  expect(await marker()).toBeNull()
  expect(posts).toBe(1)
})

for (const scenario of ['迟到成功', '错版本', '错尝试', '错修订', '不同框', '反序框', '未认领', '旧预览409', '未知409', '空题']) {
  test(`分题确认：${scenario}，另一位置的成功不作本题回执`, async ({ page }) => {
    const image = await png(page)
    await page.route('**/multi/image?id=7', route => route.fulfill({ body: image, contentType: 'image/png' }))
    let posts = 0, checks = 0
    const regions = [{ x: 0, y: 0, w: 500, h: 300 }, { x: 100, y: 600, w: 500, h: 300 }]
    const sent: Target[] = []
    const item = { label: '合成', text: '题干', regions, selected: true,
      removed: false, revision: 0, attempt: 0, origin_id: null, status: 0 }
    await page.route('**/multi/query?id=7', route => {
      if (posts) checks++
      const unseen = !posts || scenario === '未认领'
      return route.fulfill({ json: {
        phase: 'ready', version: posts && scenario === '错版本' ? 2 : 1, quality: 'clear', questions: [
          unseen ? item : { ...item, origin_id: 9, attempt: scenario === '错尝试' ? 2 : 1,
            revision: scenario === '错修订' ? 1 : 0,
            regions: scenario === '不同框' ? [{ ...regions[0], x: 1 }, regions[1]] : scenario === '反序框' ? [...regions].reverse() : regions,
            status: ['空题', '旧预览409', '未知409'].includes(scenario) ? 0 : scenario === '迟到成功' && checks === 1 ? 1 : 2 },
          { ...item, origin_id: 11, attempt: 1, status: 2 },
        ],
      } })
    })
    await page.route('**/multi/confirm?id=7', async route => {
      posts++
      sent.push(await sentItem(route))
      if (scenario === '旧预览409' || scenario === '未知409') return route.fulfill({ status: 409,
        json: { detail: scenario === '旧预览409' ? '该题已提交，请刷新核对' : '代理拒绝' } })
      if (['未认领', '不同框', '反序框'].includes(scenario)) return route.abort()
      return route.fulfill({ status: scenario === '空题' ? 502 : 504, json: { detail: scenario === '空题' ? empty : '上游超时' } })
    })
    await page.goto('/#multi?id=7')
    await page.getByRole('button', { name: '确认分题（1）' }).click()
    await page.getByRole('button', { name: '确认识别并保存' }).click()
    const first = page.locator('#split-row-0')
    if (scenario === '迟到成功') {
      await expect(first.getByRole('link', { name: '查看题目' })).toHaveAttribute('href', '#review?origin_id=9')
    } else if (scenario === '空题') {
      await expect(first.getByText(empty)).toBeVisible()
      await expect(first.getByRole('button', { name: '重试本题' })).toBeEnabled()
    } else {
      if (scenario === '旧预览409') await expect(first.getByText(/本次预览未认领/)).toBeVisible()
      else if (scenario === '未知409') await expect(first.getByText(/上游可能已计费/)).toBeVisible()
      else await expect(first.getByText(/结果未知/)).toBeVisible()
      if (['不同框', '反序框', '错修订'].includes(scenario)) await expect(first.getByText(/共享位置已入库/)).toBeVisible()
      await expect(first.getByRole('link', { name: '查看题目' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '确认分题（0）' })).toBeDisabled()
      if (['未认领', '旧预览409', '未知409'].includes(scenario)) {
        await first.getByRole('button', { name: retry }).click()
        await expect(page.getByRole('dialog').getByRole('button', { name: retry })).toBeVisible()
      }
    }
    expect(checks).toBeGreaterThan(0)
    expect(posts).toBe(1)
    expect(sent).toEqual([{ version: 1, position: 0, attempt: 0, revision: 0, regions }])
  })
}

const regions = [
  [{ x: 0, y: 0, w: 400, h: 300 }, { x: 500, y: 100, w: 300, h: 300 }],
  [{ x: 100, y: 500, w: 700, h: 400 }],
]
/** 两个待选位置使用不同的修订和有序框，避免无意间把顺序当成身份。 */
function row(position: number, attempt = 0, status = 0) {
  return { label: '合成', text: '合成题', regions: regions[position], selected: true,
    revision: position + 3, removed: false, attempt, status, origin_id: attempt ? 9 + position : null }
}
/** 校验抓到的请求必须属于指定的原位置和认领前次数。 */
function target(position: number, attempt: number): Target {
  return { position, version: 5, attempt, revision: position + 3, regions: regions[position] }
}

test('两窗口：尝试 1 空题不能授权尝试 2 的重发，其他待选题不被单项按钮提交', async ({ page: a, context }) => {
  const b = await context.newPage(), image = await png(a)
  const traffic: string[] = [], sent: Target[] = []
  let attempt = 0
  await context.route('**/multi/image?id=7', r => r.fulfill({ body: image, contentType: 'image/png' }))
  await context.route('**/multi/query?id=7', r => {
    traffic.push((r.request().frame().page() === a ? 'A' : 'B') + ':GET:' + attempt)
    return r.fulfill({ json: { version: 5, quality: 'clear', phase: 'ready', questions: [row(0, attempt), row(1)] } })
  })
  await context.route('**/multi/confirm?id=7', async r => {
    const item = await sentItem(r)
    sent.push(item)
    traffic.push((r.request().frame().page() === a ? 'A' : 'B') + ':POST:' + item.attempt)
    attempt++
    return r.fulfill({ status: attempt === 2 ? 504 : 502, json: { detail: attempt === 2 ? '等待超时' : empty } })
  })
  await a.goto('/#multi?id=7')
  await a.getByLabel('选择第 2 题').uncheck()
  await a.getByRole('button', { name: '确认分题（1）' }).click()
  await doubleClick(a.getByRole('dialog').getByRole('button', { name: '确认识别并保存' }))
  const first = a.locator('#split-row-0')
  await expect(first.getByText(empty)).toBeVisible()
  await first.getByRole('button', { name: '重试本题' }).click()
  await expect(a.getByRole('dialog').getByRole('button', { name: '确认识别并保存' })).toBeEnabled()
  await a.getByRole('button', { name: '继续调整' }).click()
  await b.goto('/#multi?id=7')
  await b.locator('#split-row-0').getByRole('button', { name: retry }).click()
  await doubleClick(b.getByRole('dialog').getByRole('button', { name: retry }))
  await expect(b.locator('#split-row-0').getByText(/上游可能已计费/)).toBeVisible()
  await a.getByTitle('刷新分题状态').click()
  await expect(first.getByText(empty)).toHaveCount(0)
  await expect(first.getByRole('button', { name: retry })).toBeEnabled()
  await a.getByLabel('选择第 2 题').check()
  await expect(a.getByRole('button', { name: '确认分题（1）' })).toBeEnabled() // 只有第二题在普通批次内。
  await first.getByRole('button', { name: retry }).click()
  await expect(a.getByRole('dialog').getByText('第 1 题', { exact: true })).toBeVisible()
  await expect(a.getByRole('dialog').getByText('第 2 题', { exact: true })).toHaveCount(0)
  expect(sent).toEqual([target(0, 0), target(0, 1)])
  await doubleClick(a.getByRole('dialog').getByRole('button', { name: retry }))
  await expect(first.getByText(empty)).toBeVisible()
  expect(sent).toEqual([target(0, 0), target(0, 1), target(0, 2)])
  expect(traffic).toEqual(['A:GET:0', 'A:POST:0', 'A:GET:1', 'B:GET:1', 'B:POST:1', 'B:GET:2', 'A:GET:2', 'A:POST:2', 'A:GET:3'])
})

test('双待选：第二题未回执时第一题仍查 1→1→2，离页不再查或发', async ({ page }) => {
  const image = await png(page)
  const sent: Target[] = [], traffic: string[] = []
  let reads = 0, inRead = 0, peak = 0, releaseBoth!: () => void, releaseRead!: () => void, releaseSecond!: () => void
  const both = new Promise<void>(done => { releaseBoth = done })
  const slowRead = new Promise<void>(done => { releaseRead = done })
  const held = new Promise<void>(done => { releaseSecond = done })
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/multi/image?id=7', r => r.fulfill({ body: image, contentType: 'image/png' }))
  await page.route('**/multi/query?id=7', async r => {
    peak = Math.max(peak, ++inRead)
    const n = reads++
    traffic.push('GET:' + n)
    if (n === 2) await slowRead
    await r.fulfill({ json: { version: 5, quality: 'clear', phase: 'ready', questions: n ?
      [{ ...row(0, 1, n < 3 ? 1 : 2), text: `共享快照 ${n}` }, row(1, 1, 1)] : [row(0), row(1)] } })
    inRead--
  })
  await page.route('**/multi/confirm?id=7', async r => {
    const item = await sentItem(r)
    sent.push(item)
    traffic.push('POST:' + item.position)
    if (sent.length === 2) releaseBoth()
    await both
    if (item.position === 1) await held
    await r.fulfill({ status: 504, json: { detail: '等待超时' } }).catch(() => {})
  })
  await page.route('**/question/query?origin_id=9', r => r.fulfill({ json: { ...question, origin_id: 9 } }))
  await page.goto('/#multi?id=7')
  await page.getByRole('button', { name: '确认分题（2）' }).click()
  const submit = page.getByRole('dialog').getByRole('button', { name: '确认识别并保存' })
  await expect(submit).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(submit)
  const first = page.locator('#split-row-0')
  await expect(first.getByText(/匹配的记录仍在识别/)).toBeVisible()
  await page.clock.runFor(3500)
  await expect.poll(() => reads).toBe(3)
  await page.clock.runFor(3500) // 同一慢 GET 未结束时，不另起轮询。
  expect(reads).toBe(3)
  releaseRead()
  await expect(first.getByText('共享快照 2')).toBeVisible()
  await page.clock.runFor(3500)
  const link = first.getByRole('link', { name: '查看题目' })
  await expect(link).toHaveAttribute('href', '#review?origin_id=9')
  await expect(page.locator('#split-row-1').getByText('识别中…')).toBeVisible()
  expect(sent.sort((a, b) => a.position - b.position)).toEqual([target(0, 0), target(1, 0)])
  expect(traffic[0]).toBe('GET:0')
  expect(traffic.slice(1, 3).sort()).toEqual(['POST:0', 'POST:1'])
  expect(traffic.slice(3)).toEqual(['GET:1', 'GET:2', 'GET:3'])
  expect(peak).toBe(1)
  await link.evaluate(el => (el as HTMLAnchorElement).click())
  await expect(page.getByRole('heading', { name: '错题审核' })).toBeVisible()
  releaseSecond()
  await page.clock.runFor(10_500)
  expect([sent.length, reads]).toEqual([2, 4])
})

for (const [name, duration, cached] of [['persistent-set', 7, false], ['local-marker', 8, true]] as const) {
  test(`${name}: 播放至末步、暂停、重播、跳步和缓存重开`, async ({ page }) => {
    const svg = readFileSync(resolve('../backend/tests/fixtures', `${name}.svg`), 'utf8').trim()
    let generated = cached, calls = 0, reviews = 0
    await page.route('**/question/query?origin_id=7', route => route.fulfill({ json: {
      ...question, review_status: reviews ? 'reviewing' : 'pending', review_revision: 7 + reviews,
      svg_animation: generated ? svg : null,
    } }))
    await page.route('**/notebook/review', route => {
      reviews++
      const body = route.request().postDataJSON()
      expect(body).toEqual({ id: 21, from_status: 'pending', to_status: 'reviewing', review_revision: 7 })
      return route.fulfill({ json: { ...body, review_revision: 8 } })
    })
    await page.route('**/notebook/animation', route => {
      generated = true
      calls++
      return route.fulfill({ json: { id: 21, content_version: version, svg_animation: svg } })
    })
    await page.goto('/#notebook/detail?id=21&origin_id=7')
    if (!cached) await page.getByRole('button', { name: '生成动画讲解' }).click()
    const player = page.locator('.movie')
    const frame = page.frameLocator('iframe[title="解题动画"]')
    if (name === 'local-marker') {
      await expect(frame.locator('marker[id="箭头"]')).toHaveCount(1)
      await expect(frame.locator('line')).toHaveAttribute('marker-end', 'url(#箭头)')
    }
    await player.getByRole('button', { name: '播放', exact: true }).click()
    await expect.poll(() => reviews).toBe(1)
    await player.getByRole('button', { name: '暂停' }).click()
    await expect(player.getByRole('button', { name: '继续播放' })).toBeEnabled()
    await player.getByRole('button', { name: /^第 3 步/ }).click()
    await expect(player.locator('.chapter')).toContainText('第 3 步')
    await player.getByRole('button', { name: '重播' }).click()
    await expect(player.locator('.chapter')).toContainText('第 1 步')
    await expect(player.locator('.chapter')).toContainText('第 3 步')
    await expect(player.getByRole('button', { name: '播放', exact: true })).toBeVisible({ timeout: 12_000 })
    const clock = await page.frameLocator('iframe[title="解题动画"]').locator('svg').evaluate(el => (el as SVGSVGElement).getCurrentTime())
    expect(clock).toBeGreaterThanOrEqual(duration - 0.05)
    expect(clock).toBeLessThan(duration + 1)
    await page.reload()
    await player.getByRole('button', { name: '播放', exact: true }).click()
    await expect(player.locator('.chapter')).toContainText('第 3 步')
    await player.getByRole('button', { name: '暂停' }).click()
    if (name === 'local-marker') await expect(frame.locator('marker[id="箭头"]')).toHaveCount(1)
    expect(calls).toBe(cached ? 0 : 1)
    expect(reviews).toBe(1)
  })
}

// 以下是前端异常响应夹具，不代表后端可以入库；事件/脚本为空，资源地址只指本机相对路径。
for (const fragment of ['无时长', '<script/>', '<g onclick=""/>', '<line marker-end="url(other.svg#arrow)"/>']) {
  test(`只读动画遇到不合规输入显示原加载错误：${fragment}`, async ({ page }) => {
    const valid = readFileSync(resolve('../backend/tests/fixtures/local-marker.svg'), 'utf8').trim()
    const svg = fragment === '无时长' ? '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"><set attributeName="fill" to="blue" dur="indefinite"/></circle></svg>' : valid.replace('</svg>', fragment + '</svg>')
    let resources = 0, models = 0
    await page.route('**/other.svg*', r => { resources++; return r.abort() })
    await page.route('**/notebook/animation', r => { models++; return r.abort() })
    await page.route('**/question/query?origin_id=7', r => r.fulfill({ json: { ...question, svg_animation: svg } }))
    await page.goto('/#notebook/detail?id=21&origin_id=7')
    await expect(page.getByRole('alert')).toContainText('动画加载失败')
    await expect(page.getByRole('button', { name: '播放', exact: true })).toBeDisabled()
    expect([resources, models]).toEqual([0, 0])
  })
}
