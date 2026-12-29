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
    const traffic: string[] = []
    let posts = 0, reads = 0
    await page.route('**/upload/identify?*', route => {
      traffic.push('POST'); posts++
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
      traffic.push('GET'); reads++
      if (scenario === '断网查失败') return route.abort()
      return route.fulfill({ json: scenario === '最近六张外' ? [] : [{ question_id, type: 'single',
        status: scenario === '直接入库' ? 2 : scenario === '504迟到成功' ? (reads === 1 ? 1 : 2) : 0 }] })
    })
    await page.goto('/#upload')
    await doubleClick(page.getByRole('button', { name: '题目识别', exact: true }))
    if (scenario === '空题') {
      await expect(page.getByText(empty)).toBeVisible()
    } else if (scenario === '504迟到成功' || scenario === '直接入库') {
      await expect(page.getByRole('button', { name: '题目审核' })).toBeVisible()
      if (scenario === '504迟到成功') expect(reads).toBeGreaterThanOrEqual(2)
      else {
        await expect(page.locator('.original-grid article').getByRole('status')).toContainText(
          `#${question_id} 本次识别已入库；当前共享状态：已入库`)
        expect(traffic[0]).toBe('POST')
        expect(traffic.at(-1)).toBe('GET')
        expect(reads).toBeGreaterThan(0)
      }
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

/** 合成最近清单与 API 的 multipart 形状一致，用编号而不是数组位置关联图片。 */
async function recentReply(image: Buffer, ids: number[], status: number | number[], time = (_id: number) => '2026-01-01T00:00:00Z') {
  const form = new FormData()
  const items = ids.map((question_id, i) => ({ question_id, status: typeof status === 'number' ? status : status[i], type: 'single', image: `image_${question_id}`,
    create_time: time(question_id) }))
  form.set('items', JSON.stringify(items))
  for (const item of items) form.set(item.image, new Blob([new Uint8Array(image)], { type: 'image/png' }), 'card.png')
  const response = new Response(form)
  return { contentType: response.headers.get('content-type')!, body: Buffer.from(await response.arrayBuffer()) }
}

/** 回执由测试显式放行，用于精确排定读、写及离页的先后。 */
function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

for (const retryOutside of [true, false]) test(`六张外按编号结算：${retryOutside ? '504 后明确重试' : '首次 POST 在途时被挤出'}`, async ({ page }) => {
  const x = 41, others = [107, 106, 105, 104, 103, 102], image = await png(page)
  const first = await recentReply(image, [x], 0), six = await recentReply(image, others, 0)
  const success = gate(), traffic: string[] = []
  let posts = 0, full = 0
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/upload/query', r => {
    traffic.push('full'); return r.fulfill(++full === 1 ? first : six)
  })
  await page.route('**/upload/query?status_only=1', r => {
    traffic.push('status'); return r.fulfill({ json: others.map(question_id => ({ question_id, type: 'single', status: 0 })) })
  })
  await page.route('**/upload/identify?*', async r => {
    traffic.push('POST:' + new URL(r.request().url()).searchParams.get('id'))
    posts++
    if (retryOutside && posts === 1) return r.fulfill({ status: 504, json: { detail: '等待超时' } })
    await success.wait
    return r.fulfill({ json: { question_id: x, status: 2 } })
  })
  await page.goto('/#upload')
  const start = page.getByRole('button', { name: '题目识别', exact: true })
  await expect(start).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(start)
  await expect.poll(() => posts).toBe(1)
  if (retryOutside) {
    await expect(page.getByText(/未收到明确识别回执/)).toBeVisible()
    await page.clock.runFor(1)
  } else {
    await expect(page.locator('.original-grid article').getByRole('status')).toContainText(`#${x} 本次识别请求中`)
    await page.clock.runFor(350) // POST 仍挂住时，轻量轮询先发现编号换了，再重读原图清单。
  }
  const ids = page.locator('.original-grid article .caption strong')
  await expect(ids).toHaveText(others.map(id => '#' + id))
  const note = page.locator('.recent > p[role="status"]').filter({ hasText: '#' + x + ' ' })
  if (retryOutside) {
    await expect(note).toContainText('已离开最近六张，结果未知')
    expect(posts).toBe(1)
    await doubleClick(note.getByRole('button', { name: retry }))
  }
  await expect(note).toContainText(`#${x} 本次识别请求中`)
  const total = retryOutside ? 2 : 1
  await expect.poll(() => posts).toBe(total)
  success.open()
  await expect(note).toContainText(`#${x} 本次识别已入库`)
  await expect(note.getByRole('button')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('xiaoxiao:unsettled-originals'))).toBeNull()
  await page.clock.runFor(1)
  await expect.poll(() => traffic.at(-1)).toBe('status')
  await page.clock.runFor(8000)
  await expect(ids).toHaveText(others.map(id => '#' + id))
  await expect(note).toContainText('本次识别已入库')
  expect(traffic).toEqual(retryOutside ? ['full', 'POST:41', 'status', 'full', 'POST:41', 'status'] :
    ['full', 'POST:41', 'status', 'full', 'status'])
})

for (const order of ['刷新已完成', '刷新仍在途', '迟到旧清单', '成功前发起的旧读1', '核对先失败']) test(`成功回执不覆盖删除后的共享状态：${order}`, async ({ page }) => {
  const x = 42, image = await png(page), initial = await recentReply(image, [x], 0), old = await recentReply(image, [x], 2)
  const heldFull = order === '刷新仍在途' || order === '成功前发起的旧读1'
  const oldOne = await recentReply(image, [x], 1)
  const post = gate(), oldFull = gate(), oldFinished = gate(), trace: string[] = []
  let full = 0, checks = 0, posts = 0
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/upload/query', async r => {
    trace.push('full:' + ++full)
    if (full === 2 && (heldFull || order === '迟到旧清单')) {
      await oldFull.wait
      await r.fulfill(order === '迟到旧清单' ? old : order === '成功前发起的旧读1' ? oldOne : initial).catch(() => {})
      oldFinished.open()
    } else await r.fulfill(initial)
  })
  await page.route('**/upload/query?status_only=1', r => {
    trace.push('status:' + ++checks)
    if (order === '核对先失败' && checks === 1) return r.abort()
    return r.fulfill({ json: [{ question_id: x, type: 'single', status: 0 }] })
  })
  await page.route('**/upload/identify?*', async r => {
    trace.push('POST:' + new URL(r.request().url()).searchParams.get('id')); posts++
    await post.wait
    trace.push('200/2'); return r.fulfill({ json: { question_id: x, status: 2 } })
  })
  await page.goto('/#upload')
  const card = page.locator('.original-grid article'), start = card.getByRole('button', { name: '题目识别' })
  const refresh = page.getByRole('button', { name: '刷新最近上传' })
  await expect(start).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(start)
  await expect.poll(() => posts).toBe(1)
  await refresh.dispatchEvent('click')
  await expect.poll(() => full).toBe(2)
  if (!heldFull && order !== '迟到旧清单') await expect(refresh).toBeEnabled()
  post.open()
  await expect(card.getByRole('status')).toContainText('#42 本次识别已入库')
  // 冻结零延迟的只读对账：此时旧 POST 自身也绝不能把当前按钮改为审核。
  await expect(start).toBeDisabled()
  await expect(card.getByRole('button', { name: '题目审核' })).toHaveCount(0)
  if (heldFull) {
    oldFull.open(); await oldFinished.wait
    await expect(refresh).toBeEnabled()
  } else if (order === '迟到旧清单') {
    // 删除通知的新清单已读到 0；旧清单的 2 不能在最后放行时覆盖它。
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('notebook-change', { detail: { type: 'delete', id: 123 } })))
    await expect.poll(() => full).toBe(3)
    await expect(refresh).toBeEnabled()
  }
  await page.clock.runFor(1)
  if (order === '核对先失败') {
    await expect(card.getByRole('status')).toContainText('当前共享状态暂未核实')
    await expect(card.getByRole('button', { name: retry })).toHaveCount(0)
    expect(posts).toBe(1)
    await page.clock.runFor(4000)
  }
  await expect(card.getByRole('status')).toContainText('#42 本次识别已入库；当前共享状态：待识别')
  if (order === '迟到旧清单') { oldFull.open(); await oldFinished.wait }
  await page.clock.runFor(8000)
  await expect(start).toBeEnabled()
  await expect(card.getByRole('button', { name: /题目审核|可能再次计费/ })).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('xiaoxiao:unsettled-originals'))).toBeNull()
  expect(trace).toEqual(['full:1', 'POST:42', 'full:2', '200/2', ...(order === '迟到旧清单' ? ['full:3'] : []),
    'status:1', ...(order === '核对先失败' ? ['status:2'] : [])])
})

for (const fullStarts of [true, false]) test(`历史成功不遮住新的共享识别轮：${fullStarts ? '完整读 1、轻量读 0' : '轻量读 1、完整读 0'}`, async ({ page }) => {
  const x = 42, other = 43, ids = [x, other], image = await png(page)
  let status = 0, posts = 0, failRead = false
  const trace: string[] = []
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/upload/query', async r => {
    trace.push('full:' + status)
    return r.fulfill(await recentReply(image, ids, [status, posts ? 1 : 0]))
  })
  await page.route('**/upload/query?status_only=1', r => {
    if (failRead) { failRead = false; trace.push('read failed'); return r.abort() }
    trace.push('light:' + status)
    return r.fulfill({ json: ids.map(question_id => ({ question_id, type: 'single', status: question_id === x ? status : 1 })) })
  })
  await page.route('**/upload/identify?*', r => {
    expect(new URL(r.request().url()).searchParams.get('id')).toBe(String(x))
    trace.push('POST'); posts++; status = 2
    return r.fulfill({ json: { question_id: x, status: 2 } })
  })
  await page.goto('/#upload')
  const card = page.getByRole('article', { name: /题卡 42$/ }), button = (name: string) => card.getByRole('button', { name, exact: true })
  const receipt = card.getByRole('status').filter({ hasText: '#42 本次识别已入库' })
  const refresh = page.getByRole('button', { name: '刷新最近上传' })
  await expect(button('题目识别')).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(button('题目识别'))
  await expect(receipt).toContainText('正在核对当前共享状态')
  await page.clock.runFor(1)
  await expect(receipt).toContainText('当前共享状态：已入库')
  expect(trace).toEqual(['full:0', 'POST', 'light:2'])

  /** 使用另一张仍在识别的卡维持低频轮询，每次等待快照实际展示。 */
  async function read(value: number, full: boolean, delay = 1800) {
    status = value
    if (full) await refresh.dispatchEvent('click')
    else await page.clock.runFor(delay)
    await expect(receipt).toContainText('当前共享状态：' + ['待识别', '识别中', '已入库'][value])
    expect(trace.at(-1)).toBe((full ? 'full:' : 'light:') + value)
  }
  failRead = true
  await page.clock.runFor(1800)
  await expect(page.getByText(/识别状态暂不可用/)).toBeVisible()
  await read(0, false, 4000) // 删除复位；读失败不能补造一个未见过的 1。
  await expect(button('题目识别')).toBeEnabled()
  await expect(button(retry)).toHaveCount(0)
  await read(1, fullStarts)
  await expect(button('识别中')).toBeDisabled()
  await read(0, !fullStarts)
  await expect(card.getByText(/共享识别从「识别中」回到「待识别」/)).toBeVisible()
  await expect(button(retry)).toBeEnabled()
  await expect(button('题目识别')).toHaveCount(0)
  expect(posts).toBe(1)

  // 下一轮正常入库，任何一种 GET 的 2 都清除共享风险；删除后仍是普通识别。
  await read(1, !fullStarts)
  await read(2, fullStarts)
  await expect(button('题目审核')).toBeEnabled()
  await read(0, !fullStarts)
  await expect(button('题目识别')).toBeEnabled()
  await expect(card.getByText(/共享识别从「识别中」回到「待识别」/)).toHaveCount(0)
  await read(1, fullStarts)
  await read(0, !fullStarts)
  await expect(button(retry)).toBeEnabled()
  expect(posts).toBe(1)
  await doubleClick(button(retry))
  await expect(receipt).toContainText('正在核对当前共享状态')
  await page.clock.runFor(1)
  await expect(button('题目审核')).toBeEnabled()
  expect(trace.slice(-2)).toEqual(['POST', 'light:2'])
  expect(posts).toBe(2)
})

/** 模拟不可变的入库秒数和自增编号；完整/轻量 GET 从同一批原图按真实排序各取六张。 */
async function recentSix(page: Page) {
  const x = 101, y = 107, image = await png(page)
  const bank = new Map([100, 101, 102, 103, 104, 105, 106].map(id => [id, 0]))
  const time = (id: number) => id === y ? '2026-01-01T11:00:00Z' :
    id < 104 ? '2026-01-01T09:40:00Z' : '2026-01-01T09:50:00Z'
  const reads: { kind: string; ids: number[] }[] = [], writes: string[] = []
  const fault = { full: false }
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/upload/query*', async r => {
    const ids = [...bank.keys()].sort((a, b) => time(b).localeCompare(time(a)) || b - a).slice(0, 6)
    if (new URL(r.request().url()).searchParams.get('status_only') === '1') {
      reads.push({ kind: 'light', ids })
      return r.fulfill({ json: ids.map(question_id => ({ question_id, type: 'single', status: bank.get(question_id) })) })
    }
    reads.push({ kind: fault.full ? 'full failed' : 'full', ids })
    if (fault.full) { fault.full = false; return r.abort() }
    return r.fulfill(await recentReply(image, ids, ids.map(id => bank.get(id)!), time))
  })
  await page.route('**/upload/identify?*', r => {
    const id = Number(new URL(r.request().url()).searchParams.get('id'))
    expect(r.request().method()).toBe('POST'); expect(id).toBe(x)
    writes.push(`identify:${id}`); bank.set(id, 2)
    return r.fulfill({ json: { question_id: id, status: 2 } })
  })
  await page.route('**/upload', r => {
    expect(r.request().method()).toBe('POST')
    expect(r.request().headers()['content-type']).toContain('multipart/form-data')
    writes.push(`upload:${y}`); bank.set(y, 0)
    return r.fulfill({ status: 201, json: { question_id: y, create_time: time(y) } })
  })
  await page.route('**/upload/delete?*', r => {
    const id = Number(new URL(r.request().url()).searchParams.get('id'))
    expect(r.request().method()).toBe('DELETE'); expect(bank.delete(id)).toBe(true)
    writes.push(`delete:${id}`); return r.fulfill({ status: 204 })
  })
  await page.goto('/#upload')
  const card = (id: number) => page.getByRole('article', { name: new RegExp(`题卡 ${id}$`) })
  const button = (id: number, name: string) => card(id).getByRole('button', { name, exact: true })
  const order = (ids: number[]) => expect(page.locator('.original-grid .caption strong')).toHaveText(ids.map(id => '#' + id))
  const refresh = () => page.getByRole('button', { name: '刷新最近上传' }).dispatchEvent('click')
  await order([106, 105, 104, 103, 102, x])
  await page.clock.pauseAt(new Date(time(y)))
  return { x, y, image, bank, reads, writes, fault, card, button, order, refresh }
}

for (const scenario of ['见1后缺席', '已有retry后缺席', '补回2', '只换位']) {
  test(`最近六张不等于全部原图：${scenario}`, async ({ page }) => {
    const { x, y, image, bank, reads, writes, card, button, order, refresh } = await recentSix(page)
    await doubleClick(button(x, '题目识别'))
    const receipt = card(x).getByRole('status').filter({ hasText: '#101 本次识别已入库' })
    await expect(receipt).toContainText('正在核对当前共享状态')
    await page.clock.runFor(1)
    await expect(button(x, '题目审核')).toBeEnabled()
    bank.set(x, 0) // 其他页只删错题，不删原图 X。
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('notebook-change', { detail: { type: 'delete', id: 21 } })))
    await expect(button(x, '题目识别')).toBeEnabled()
    bank.set(x, 1); await refresh()
    await expect(receipt).toContainText('当前共享状态：识别中')
    expect(reads.map(r => r.kind)).toEqual(['full', 'light', 'full', 'full'])
    if (scenario === '只换位') {
      bank.set(x, 0)
      await button(106, '删除题卡').dispatchEvent('click')
      await order([105, 104, 103, 102, x, 100]) // X 仍在清单里；占据原第六位的是从未见过 1 的 100。
      await expect(button(x, retry)).toBeEnabled()
      await expect(button(100, '题目识别')).toBeEnabled()
      expect(writes).toEqual(['identify:101', 'delete:106'])
      return
    }
    if (scenario !== '见1后缺席') {
      bank.set(x, 0); await refresh()
      await expect(button(x, retry)).toBeEnabled()
    }
    await page.locator('input[type=file]').setInputFiles({ name: 'Y.png', mimeType: 'image/png', buffer: image })
    const save = page.getByRole('button', { name: '上传并保存' })
    await expect(save).toBeEnabled(); await save.dispatchEvent('click')
    await order([y, 106, 105, 104, 103, 102])
    await expect(card(x)).toHaveCount(0)
    await expect(button(y, '题目识别')).toBeEnabled()
    await expect(page.getByRole('button', { name: retry })).toHaveCount(0)
    expect(writes).toEqual(['identify:101', 'upload:107'])
    if (scenario === '已有retry后缺席') {
      const count = reads.length // 删除错题通知只是重读清单，不是本页删除原图的 204。
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('notebook-change', { detail: { type: 'delete', id: 22 } })))
      await expect.poll(() => reads.length).toBe(count + 1)
      await expect(page.getByRole('button', { name: '刷新最近上传' })).toBeEnabled()
    }
    const before = reads.length
    await page.clock.runFor(12_000) // 六张均空闲：留下 X 的观察不应使后台继续查询或提交。
    expect(reads).toHaveLength(before)
    bank.set(x, scenario === '补回2' ? 2 : 0)
    await button(y, '删除题卡').dispatchEvent('click')
    await order([106, 105, 104, 103, 102, x])
    if (scenario === '补回2') {
      await expect(button(x, '题目审核')).toBeEnabled()
      bank.set(x, 0); await refresh()
      await expect(button(x, '题目识别')).toBeEnabled(); await expect(button(x, retry)).toHaveCount(0)
    } else {
      await expect(receipt).toContainText('当前共享状态：待识别')
      await expect(card(x).getByText(/共享识别从「识别中」回到「待识别」/)).toBeVisible()
      await expect(button(x, retry)).toBeEnabled(); await expect(button(x, '题目识别')).toHaveCount(0)
    }
    await refresh(); await expect(page.getByRole('button', { name: '刷新最近上传' })).toBeEnabled()
    await page.clock.runFor(8000)
    expect(writes).toEqual(['identify:101', 'upload:107', 'delete:107'])
    if (scenario !== '补回2') {
      await doubleClick(button(x, retry))
      await expect(receipt).toContainText('正在核对当前共享状态')
      await page.clock.runFor(1)
      await expect(button(x, '题目审核')).toBeEnabled()
      expect(writes).toEqual(['identify:101', 'upload:107', 'delete:107', 'identify:101'])
    }
  })
}

test('轻量清单缺 X 后完整读失败，随后轻量读按原顺序补回 X=0 仍需明确重试', async ({ page }) => {
  const { x, y, bank, reads, writes, fault, card, button, order, refresh } = await recentSix(page)
  const initial = [106, 105, 104, 103, 102, x], shifted = [y, ...initial.slice(0, 5)]
  bank.set(x, 1); await refresh(); await expect(button(x, '识别中')).toBeDisabled()
  bank.set(y, 0); fault.full = true // 他页上传 Y；本页仍显示最后一次完整读取的六张。
  await page.clock.runFor(1800)
  await expect(page.getByRole('button', { name: '重新加载' })).toBeEnabled()
  await order(initial)
  bank.delete(y); bank.set(x, 0) // 他页删除 Y，下一次轻量结果与画面的编号/顺序相同，不需要重读原图。
  await page.clock.runFor(1800)
  await expect(button(x, retry)).toBeEnabled(); await expect(button(x, '题目识别')).toHaveCount(0)
  expect(reads).toEqual([{ kind: 'full', ids: initial }, { kind: 'full', ids: initial }, { kind: 'light', ids: shifted },
    { kind: 'full failed', ids: shifted }, { kind: 'light', ids: initial }])
  expect(writes).toEqual([])
  await button(x, '删除题卡').dispatchEvent('click') // 本页实际删原图，不伪造同一自增编号再次出现。
  await order([106, 105, 104, 103, 102, 100]); await expect(card(x)).toHaveCount(0)
  const before = reads.length
  await page.clock.runFor(12_000)
  expect(reads).toHaveLength(before)
  expect(writes).toEqual(['delete:101'])
})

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
            revision: scenario === '错修订' ? 2 : 0,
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
    await expect(page.locator('#split-row-1').getByRole('link', { name: '查看题目' })).toHaveAttribute('href', '#review?origin_id=11')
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
  [{ x: 100, y: 500, w: 700, h: 250 }, { x: 300, y: 800, w: 350, h: 150 }],
  [{ x: 200, y: 600, w: 500, h: 300 }],
  [{ x: 0, y: 500, w: 900, h: 400 }],
]
/** 两个待选位置使用不同的修订和有序框，避免无意间把顺序当成身份。 */
function row(position: number, attempt = 0, status = 0) {
  return { label: '合成', text: '合成题', regions: regions[position], selected: true,
    revision: 2 * (position + 1), removed: false, attempt, status, origin_id: attempt ? 9 + position : null }
}
/** 校验抓到的请求必须属于指定的原位置和认领前次数。 */
function target(position: number, attempt: number): Target {
  return { position, version: 5, attempt, revision: 2 * (position + 1), regions: regions[position] }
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

for (const scenario of ['旧预览409', '丢回执反序', '匹配迟到', '排队离开']) {
  test(`分题链接只来自本地任务的证据：${scenario}`, async ({ page }) => {
    const four = scenario === '排队离开', count = four ? 4 : 2, ids = Array.from({ length: count }, (_, i) => i)
    const image = await png(page), bothStarted = gate(), release = gate(), finished = gate()
    const sent: Target[] = [], trace: string[] = []
    let reads = 0, answered = false, lateReplies = 0
    await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
    await page.route('**/multi/image?id=7', r => r.fulfill({ contentType: 'image/png', body: image }))
    await page.route('**/multi/query?id=7', r => {
      const n = reads++
      trace.push('GET:' + n)
      const questions = ids.map(i => {
        if (!n) return row(i)
        // 他页占了第二/第四位置；回执到来前不能借这些已入库行打开题目。
        if (i === 1 || i === 3) {
          if (i === 1 && scenario === '匹配迟到') return { ...row(i, 1, answered ? 2 : 1), origin_id: 101 }
          const other = scenario === '丢回执反序' ? [...regions[i]].reverse() : [{ ...regions[i][0], x: 47 }]
          return { ...row(i, 1, 2), regions: other, origin_id: 100 + i }
        }
        return row(i, 1, i === 0 ? 2 : 1)
      })
      return r.fulfill({ json: { version: 5, phase: 'ready', quality: 'clear', questions } })
    })
    await page.route('**/multi/confirm?id=7', async r => {
      const cut = await sentItem(r)
      sent.push(cut); trace.push('POST:' + cut.position)
      if (sent.length === 2) bothStarted.open()
      await bothStarted.wait
      if (cut.position === 0) return r.fulfill({ json: { position: 0, origin_id: 9, status: 2 } })
      await release.wait
      answered = true
      if (scenario === '旧预览409') await r.fulfill({ status: 409, json: { detail: '该题已提交，请刷新核对' } })
      else await r.abort().catch(() => {})
      if (++lateReplies === (four ? 2 : 1)) finished.open()
    })
    await page.route('**/question/query?origin_id=9', r => r.fulfill({ json: { ...question, origin_id: 9 } }))
    await page.goto('/#multi?id=7')
    await page.getByRole('button', { name: `确认分题（${count}）` }).click()
    const confirm = page.getByRole('dialog').getByRole('button', { name: '确认识别并保存' })
    await expect(confirm).toBeEnabled()
    await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
    await doubleClick(confirm)
    const link = (position: number) => page.locator(`#split-row-${position}`).getByRole('link', { name: '查看题目' })
    await expect.poll(() => reads).toBe(2)
    await expect(page.locator('.multi .pend')).toContainText('识别中')
    // 等待共享快照应用而不是只等待请求抵达。
    await expect(page.locator('.multi .bottom .chips')).toContainText(`已入库 ${four ? 3 : scenario === '匹配迟到' ? 1 : 2} 题`)
    await expect(link(0)).toHaveAttribute('href', '#review?origin_id=9')
    await expect(link(1)).toHaveCount(0)
    if (four) {
      await expect(page.locator('#split-row-3').getByText('排队中')).toBeVisible()
      await expect(link(3)).toHaveCount(0)
      await expect.poll(() => sent.length).toBe(3)
      await link(0).evaluate(el => (el as HTMLAnchorElement).click())
      await expect(page.getByRole('heading', { name: '错题审核' })).toBeVisible()
    }
    release.open(); await finished.wait
    if (!four) {
      if (scenario === '匹配迟到') await expect(link(1)).toHaveAttribute('href', '#review?origin_id=101')
      else {
        await expect(page.locator('#split-row-1').getByRole('status')).toContainText(
          scenario === '旧预览409' ? '本次预览未认领' : '结果未知')
        await expect(link(1)).toHaveCount(0)
      }
      await expect.poll(() => reads).toBe(3)
      await expect(page.getByTitle('刷新分题状态')).toBeEnabled()
    }
    await page.clock.runFor(8000)
    expect(sent.map(t => t.position).sort()).toEqual(four ? [0, 1, 2] : [0, 1])
    for (const cut of sent) expect(cut).toEqual(target(cut.position, 0))
    expect(trace[0]).toBe('GET:0')
    expect(trace.slice(1, 3).sort()).toEqual(['POST:0', 'POST:1'])
    expect(trace.slice(3).sort()).toEqual(four ? ['GET:1', 'POST:2'] : ['GET:1', 'GET:2'])
  })
}

for (const later of ['删除复位', '另次同框', '另次异框', '另次反序']) test(`分题成功回执与后续有效快照分别解释：${later}`, async ({ page }) => {
  const image = await png(page), firstCheck = gate(), sent: Target[] = [], trace: string[] = []
  let reads = 0
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/multi/image?id=7', r => r.fulfill({ body: image, contentType: 'image/png' }))
  await page.route('**/multi/query?id=7', async r => {
    const n = reads++
    trace.push('GET:' + n)
    if (n === 1) {
      await firstCheck.wait
      if (later === '删除复位') return r.abort()
    }
    const crop = !n ? row(0) : n === 1 ? row(0, 1, 2) : later === '删除复位' ? row(0, sent.length, 0) : {
      ...row(0, 2, 2), // 同一裁图来源 9 被第二次认领复用；即使框也相同，attempt 仍不匹配。
      regions: later === '另次反序' ? [...regions[0]].reverse() : later === '另次异框' ? [{ ...regions[0][0], x: 25 }] : regions[0],
    }
    return r.fulfill({ json: { version: 5, phase: 'ready', quality: 'clear', questions: [crop] } })
  })
  await page.route('**/multi/confirm?id=7', async r => {
    const item = await sentItem(r)
    trace.push('POST:' + item.attempt); sent.push(item)
    return sent.length === 1 ? r.fulfill({ json: { position: 0, status: 2, origin_id: 9 } }) :
      r.fulfill({ status: 502, json: { detail: empty } })
  })
  await page.goto('/#multi?id=7')
  await page.getByRole('button', { name: '确认分题（1）' }).click()
  const submit = page.getByRole('dialog').getByRole('button', { name: '确认识别并保存' })
  await expect(submit).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(submit)
  const card = page.locator('#split-row-0'), link = card.getByRole('link', { name: '查看题目' })
  await expect(link).toHaveAttribute('href', '#review?origin_id=9')
  firstCheck.open()
  if (later === '删除复位') await expect(page.getByRole('alert')).toBeVisible()
  else await expect(card.getByRole('status')).toContainText('共享位置已入库')
  const refresh = page.getByTitle('刷新分题状态')
  await expect(refresh).toBeEnabled()
  await refresh.dispatchEvent('click')
  await expect(card.getByRole('status')).toContainText(later === '删除复位' ? '共享位置当前未入库' : '与本次记录不匹配')
  await expect(link).toHaveCount(0)
  await expect(page.getByRole('button', { name: '确认分题（0）' })).toBeDisabled()
  expect(sent).toEqual([target(0, 0)])
  expect(trace).toEqual(['GET:0', 'POST:0', 'GET:1', 'GET:2'])
  if (later === '删除复位') {
    const again = card.getByRole('button', { name: retry })
    await expect(again).toBeEnabled()
    await expect(card.getByRole('button', { name: '删除该分题' })).toBeEnabled()
    await expect(card.getByRole('button', { name: '调整题框' })).toBeEnabled()
    await again.dispatchEvent('click')
    const confirmed = page.getByRole('dialog').getByRole('button', { name: retry })
    await expect(confirmed).toBeEnabled()
    expect(sent).toHaveLength(1)
    await doubleClick(confirmed)
    await expect(card.getByText(empty)).toBeVisible()
    expect(sent).toEqual([target(0, 0), target(0, 1)])
    expect(trace.slice(-2)).toEqual(['POST:1', 'GET:3'])
  } else {
    await expect(card.getByRole('status')).toContainText('共享位置已入库')
    await expect(card.getByRole('button', { name: /重试|调整题框|删除该分题/ })).toHaveCount(0)
  }
})

test('成功前发起的旧 GET 晚回 0 不撤销新回执，单飞补读 2 后才核对开题入口', async ({ page }) => {
  const image = await png(page), both = gate(), secondPost = gate(), earlyRead = gate(), freshRead = gate()
  const sent: Target[] = [], trace: string[] = []
  let reads = 0
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await page.route('**/multi/image?id=7', r => r.fulfill({ body: image, contentType: 'image/png' }))
  await page.route('**/multi/query?id=7', async r => {
    const n = reads++
    trace.push('GET:' + n)
    if (n === 1) await earlyRead.wait
    if (n === 2) await freshRead.wait
    return r.fulfill({ json: { version: 5, phase: 'ready', quality: 'clear', questions: [
      n ? row(0, 1, 2) : row(0), { ...(n === 2 ? row(1, 1, 2) : row(1)), text: `读取快照 ${n}` },
    ] } })
  })
  await page.route('**/multi/confirm?id=7', async r => {
    const item = await sentItem(r)
    sent.push(item); trace.push('POST:' + item.position)
    if (sent.length === 2) both.open()
    await both.wait
    if (item.position === 1) await secondPost.wait
    trace.push('200:' + item.position)
    return r.fulfill({ json: { position: item.position, origin_id: 9 + item.position, status: 2 } })
  })
  await page.goto('/#multi?id=7')
  await page.getByRole('button', { name: '确认分题（2）' }).click()
  const submit = page.getByRole('dialog').getByRole('button', { name: '确认识别并保存' })
  await expect(submit).toBeEnabled()
  await page.clock.pauseAt(new Date('2026-01-01T11:00:00Z'))
  await doubleClick(submit)
  await expect.poll(() => reads).toBe(2)
  const card = page.locator('#split-row-1'), link = card.getByRole('link', { name: '查看题目' })
  await expect(link).toHaveCount(0)
  secondPost.open()
  await expect(link).toHaveAttribute('href', '#review?origin_id=10')
  earlyRead.open()
  await expect(card.getByText('读取快照 1')).toBeVisible()
  await expect.poll(() => reads).toBe(3)
  await expect(card.getByRole('status')).toContainText('尚未核对当前共享状态')
  await expect(link).toHaveAttribute('href', '#review?origin_id=10')
  await expect(card.getByRole('button', { name: /重试本题|可能再次计费/ })).toHaveCount(0)
  freshRead.open()
  await expect(card.getByText('读取快照 2')).toBeVisible()
  await expect(card.getByRole('status')).toContainText('共享位置已入库')
  await expect(link).toHaveAttribute('href', '#review?origin_id=10')
  await expect(page.getByTitle('刷新分题状态')).toBeEnabled()
  await page.clock.runFor(7000)
  expect(sent.sort((a, b) => a.position - b.position)).toEqual([target(0, 0), target(1, 0)])
  expect(trace.slice(1, 3).sort()).toEqual(['POST:0', 'POST:1'])
  expect([trace[0], ...trace.slice(3)]).toEqual(['GET:0', '200:0', 'GET:1', '200:1', 'GET:2'])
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
