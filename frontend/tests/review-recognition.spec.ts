import { expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from './fixtures'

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

test('列表缺版本先读详情，撤销不得改用其他页面绕回后的版本', async ({ page }) => {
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
  await page.getByRole('button', { name: '标熟', exact: true }).click()
  await expect(page.getByRole('button', { name: '再复习' })).toBeVisible()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByText('复习状态已变化，正在刷新')).toBeVisible()
  await expect.poll(() => reads).toBeGreaterThanOrEqual(3)
  expect(detailReads).toBeGreaterThan(0)
  expect(requests).toEqual([
    { id: 21, from_status: 'reviewing', to_status: 'mastered', review_revision: 7 },
    { id: 21, from_status: 'mastered', to_status: 'reviewing', review_revision: 8 },
  ])
})

for (const scenario of ['504迟到成功', '断网复位', '查询失败', '最近六张外', '空题', '其他502']) {
  test(`单图：${scenario}，不自动重发`, async ({ page, baseURL }) => {
    const saved = await page.request.post('/upload', { multipart: { image: {
      name: 'synthetic.png', mimeType: 'image/png', buffer: await png(page),
    } }, headers: { Origin: baseURL!, 'X-Xiaoxiao-Request': '1' } })
    expect(saved.status()).toBe(201)
    const { question_id } = await saved.json()
    let posts = 0, reads = 0
    await page.route('**/upload/identify?*', route => {
      posts++
      if (scenario === '断网复位' && posts === 1) return route.abort()
      return route.fulfill({ status: scenario === '空题' || scenario === '其他502' || posts > 1 ? 502 : 504,
        json: { detail: scenario === '空题' || posts > 1 ? empty : '上游故障' } })
    })
    if (scenario === '最近六张外') {
      // 对账后重读完整清单，不再展示该卡片，也不能在缺卡时直接重发。
      await page.route('**/upload/query', r => reads ? r.fulfill({
        contentType: 'multipart/form-data; boundary=mock',
        body: '--mock\r\nContent-Disposition: form-data; name="items"\r\n\r\n[]\r\n--mock--\r\n',
      }) : r.continue())
    }
    await page.route('**/upload/query?status_only=1', route => {
      reads++
      if (scenario === '查询失败') return route.abort()
      return route.fulfill({ json: scenario === '最近六张外' ? [] : [{ question_id, type: 'single',
        status: scenario === '504迟到成功' ? (reads === 1 ? 1 : 2) : 0 }] })
    })
    await page.goto('/#upload')
    await page.getByRole('button', { name: '题目识别', exact: true }).click()
    if (scenario === '空题') {
      await expect(page.getByText(empty)).toBeVisible()
    } else if (scenario === '504迟到成功') {
      await expect(page.getByRole('button', { name: '题目审核' })).toBeVisible()
      expect(reads).toBeGreaterThanOrEqual(2)
    } else {
      const reason = scenario === '最近六张外' ? '已离开最近六张，结果未知' : scenario === '查询失败' ? '状态查询失败，识别结果未知' : '本机未完成识别，上游可能已计费'
      await expect(page.getByText(reason, { exact: false })).toBeVisible()
      if (scenario === '最近六张外') await expect(page.locator('.original-grid article')).toHaveCount(0)
      else await expect(page.getByRole('button', { name: retry })).toBeVisible()
      await expect(page.getByText(empty)).toHaveCount(0)
      expect(reads).toBeGreaterThan(0)
    }
    expect(posts).toBe(1)
    if (scenario === '断网复位') {
      await page.getByRole('button', { name: retry }).click()
      await expect(page.getByText(empty)).toBeVisible()
      expect(posts).toBe(2)
    }
  })
}

for (const scenario of ['迟到成功', '错版本', '错尝试', '未认领', '空题']) {
  test(`分题确认：${scenario}，另一位置的成功不作本题回执`, async ({ page }) => {
    const image = await png(page)
    await page.route('**/multi/image?id=7', route => route.fulfill({ body: image, contentType: 'image/png' }))
    let posts = 0, checks = 0
    const item = { label: '合成', text: '题干', regions: [{ x: 0, y: 0, w: 1000, h: 1000 }], selected: true,
      removed: false, revision: 0, attempt: 0, origin_id: null, status: 0 }
    await page.route('**/multi/query?id=7', route => {
      if (posts) checks++
      const unseen = !posts || scenario === '未认领'
      return route.fulfill({ json: {
        phase: 'ready', version: posts && scenario === '错版本' ? 2 : 1, quality: 'clear', questions: [
          unseen ? item : { ...item, origin_id: 9, attempt: scenario === '错尝试' ? 2 : 1,
            status: scenario === '空题' ? 0 : scenario === '迟到成功' && checks === 1 ? 1 : 2 },
          { ...item, origin_id: 11, attempt: 1, status: 2 },
        ],
      } })
    })
    await page.route('**/multi/confirm?id=7', route => {
      posts++
      if (scenario === '未认领') return route.abort()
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
      await expect(first.getByText(/结果未知/)).toBeVisible()
      await expect(first.getByRole('link', { name: '查看题目' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: '确认分题（0）' })).toBeDisabled()
      if (scenario === '未认领') {
        await first.getByRole('button', { name: retry }).click()
        await expect(page.getByRole('dialog').getByRole('button', { name: retry })).toBeVisible()
      }
    }
    expect(checks).toBeGreaterThan(0)
    expect(posts).toBe(1)
  })
}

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
    await expect(player.getByRole('button', { name: '播放', exact: true })).toBeEnabled()
    expect(calls).toBe(cached ? 0 : 1)
    expect(reviews).toBe(1)
  })
}

test('没有有限动画时长或有效旁白时，沿用加载错误而非启动播放器', async ({ page }) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"><set attributeName="fill" to="blue" dur="indefinite"/></circle></svg>'
  await page.route('**/question/query?origin_id=7', r => r.fulfill({ json: { ...question, svg_animation: svg } }))
  await page.goto('/#notebook/detail?id=21&origin_id=7')
  await expect(page.getByRole('alert')).toContainText('动画加载失败')
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeDisabled()
})
