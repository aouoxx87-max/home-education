import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { isolatedServer } from './isolated-server'
import { openLegacyPaper } from './legacy-paper'

async function synthetic(page: Page) {
  return {
    name: '数学活动单（合成）.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      await page.evaluate(() => {
        const c = document.createElement('canvas')
        c.width = 1150
        c.height = 1160
        const d = c.getContext('2d')!
        d.fillStyle = 'white'
        d.fillRect(0, 0, c.width, c.height)
        d.fillStyle = '#151515'
        d.font = '48px Arial'
        for (const [i, text] of [
          '1.  Kite area =',
          '2.  45 + 32 =',
          '3.  18 + 24 =',
          '4.  36 + 15 =',
        ].entries())
          d.fillText(text, 65, [105, 600, 820, 1040][i])
        d.lineWidth = 4
        d.strokeStyle = '#203755'
        d.beginPath()
        d.moveTo(220, 310)
        d.lineTo(510, 186)
        d.lineTo(563, 310)
        d.lineTo(510, 434)
        d.closePath()
        d.stroke()
        for (const sign of [-1, 1]) {
          const y = 310 + sign * 124
          d.beginPath()
          d.moveTo(496, y - sign * 6)
          d.lineTo(502, y - sign * 20)
          d.lineTo(516, y - sign * 14)
          d.stroke()
          d.font = '28px Arial'
          d.fillText('7 dm', 330, 310 + sign * 86)
          d.fillText('3 dm', 554, 310 + sign * 67)
        }
        return c.toDataURL().split(',')[1]
      }),
      'base64',
    ),
  }
}

test('合成整卷四选二、刷新重启、模拟视觉风筝与五态双尺寸', async ({ page, browser }) => {
  test.setTimeout(180000)
  const live = false,
    server = await isolatedServer(live)
  const artifact = process.env.XINGYA_EVIDENCE_DIR
  async function shot(name: string) {
    for (const [kind, w, h] of [
      ['desktop', 1360, 900],
      ['mobile', 390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(w)
      if (artifact) {
        mkdirSync(resolve(artifact, kind), { recursive: true })
        const height = await page.evaluate(() => document.documentElement.scrollHeight)
        await page.setViewportSize({ width: w, height })
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({ path: resolve(artifact, kind, name + '.png') })
      }
    }
    await page.setViewportSize({ width: 1360, height: 900 })
  }
  const base = server.url + '/api/subjects/math'
  let ark = 'not-requested'
  try {
    await page.goto(server.url)
    await page.getByText('上传第一道错题').click()
    await shot('02-上传试卷')
    await openLegacyPaper(page, await synthetic(page))
    await expect(page.getByRole('heading', { name: '哪些题做错了？' })).toBeVisible({ timeout: 40000 })
    const paperUrl = page.url()
    const paperPath = base + '/papers/' + paperUrl.split('/').at(-1)
    await expect(page.getByRole('checkbox')).toHaveCount(4)
    await expect(page.locator('input:checked')).toHaveCount(0)
    await page.getByRole('button', { name: '校对第 1 题' }).click()
    const stem = page.getByLabel('题干', { exact: true }).first()
    await stem.fill('一张风筝面由两个全等的直角三角形拼成。求风筝面的面积：[blank:area] 平方分米。')
    await page.route(
      '**/papers/*/questions/0',
      (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ detail: '测试：保存中断，请重试' }),
        }),
      { times: 1 },
    )
    await page.getByText('保存草稿', { exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('保存中断')
    await expect(stem).toContainText('风筝')
    await page.getByText('保存草稿', { exact: true }).click()
    await expect(page.getByText('草稿已保存')).toBeVisible()
    await page.getByText('知识点、可信答案与几何条件').click()
    await page.getByLabel('知识点', { exact: true }).fill('组合图形')
    await page.getByLabel('可信答案 1').fill('21')
    await page
      .getByLabel('核对讲解')
      .fill('连接左右顶点，每块面积为 7 × 3 ÷ 2 = 10.5 平方分米；两块合计 21 平方分米。')
    await page.getByLabel(/已核对：风筝/).check()
    await page.getByLabel('直角边 1').fill('7')
    await page.getByLabel('直角边 2').fill('3')
    await page.getByText('确认校对', { exact: true }).click()
    await page.getByLabel('选择第 1 题').check()
    await page.getByLabel('选择第 2 题').check()
    await shot('03-识别与勾选')
    await page.getByText('加入历史错题（2）').click()
    await expect(page.locator('.question-card')).toHaveCount(2)
    await page.reload()
    await expect(page.locator('.question-card')).toHaveCount(2)
    await server.restart()
    await page.reload()
    await expect(page.locator('.question-card')).toHaveCount(2)
    const other = await browser.newPage()
    try {
      await other.goto(server.url + '/#math')
      await expect(other.getByText('上传第一道错题')).toBeVisible({ timeout: 15_000 })
      expect((await other.request.get(paperPath)).status()).toBe(404)
      expect(await (await other.request.get(base + '/papers')).json()).toEqual([])
      expect((await (await other.request.get(base + '/mistakes')).json()).total).toBe(0)
    } finally {
      await other.close()
    }
    await page.request.delete(server.url + '/api/session')
    await page.goto('about:blank')
    await page.goto(paperUrl)
    await expect(page.getByRole('checkbox')).toHaveCount(4)
    await page.reload()
    await expect(page).toHaveURL(paperUrl)
    await expect(page.getByRole('checkbox')).toHaveCount(4)
    await page.getByLabel('选择第 1 题').check()
    await page.getByLabel('选择第 2 题').check()
    await page.getByText('加入历史错题（2）').click()
    await expect(page.getByRole('status')).toContainText('新增 0')
    await shot('01-历史错题')
    for (const [w,columns] of [[1280,3],[800,2],[390,1]]) {
      await page.setViewportSize({width:w,height:520})
      await expect.poll(()=>page.locator('.history .m-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(columns)
    }
    const kiteCard=page.locator('.question-card').filter({hasText:'风筝的面积'})
    await kiteCard.scrollIntoViewIfNeeded();const y=await page.evaluate(()=>window.scrollY);expect(y).toBeGreaterThan(0)
    await kiteCard.click();await page.getByRole('link',{name:/返回历史错题/}).click();await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(y)
    await page.setViewportSize({width:1360,height:900})
    await page.getByRole('button', { name: '待订正', exact: true }).click()
    await page.getByRole('link').filter({ hasText: '风筝的面积' }).click()
    await expect(page.getByText('拆一拆风筝')).toBeVisible()
    await shot('04-单题学习')
    await page.getByText('连接上下顶点', { exact: true }).click()
    await expect(page.getByText(/再观察两个直角/)).toBeVisible()
    await page.getByText('连接左右顶点', { exact: true }).click()
    await page.getByRole('button', { name: '重来', exact: false }).click()
    await page.getByText('连接左右顶点', { exact: true }).click()
    await page.getByLabel('每块面积').fill('10.5')
    await page.getByText('核对每块面积').click()
    await page.getByText('回到填空处').click()
    const answer = page.locator('.answer input').first()
    await page.request.delete(server.url + '/api/session')
    let attempts = 0
    page.on('request', r => {
      if (r.url().endsWith('/attempts') && r.method() === 'POST') attempts++
    })
    await answer.fill('10.5')
    await page.getByText('核对答案', { exact: true }).click()
    await expect(page.getByText(/未自动重试/)).toBeVisible()
    expect(attempts).toBe(1)
    await expect(answer).toHaveValue('10.5')
    await page.getByText('核对答案', { exact: true }).click()
    await expect(page.getByText('还差一点，再试一次。')).toBeVisible()
    await answer.fill('21')
    await page.getByText('核对答案', { exact: true }).click()
    await expect(page.getByText(/已记为已订正/)).toBeVisible()
    await page.getByText('看讲解', { exact: false }).click()
    await expect(page.locator('.solution')).toContainText('10.5')
    await page.getByText('生成类似题目', { exact: false }).click()
    await expect(
      page.locator('.similar .answer').or(page.locator('.similar [role=alert]')).first(),
    ).toBeVisible({ timeout: 90000 })
    const count = await page.locator('.similar .answer').count()
    ark = count === 3 ? 'ready:3' : await page.locator('.similar [role=alert]').innerText()
    console.log(`ARK ${live ? 'LIVE' : 'NO-KEY'} ${ark}`)
    if (!live) expect(ark).toContain('SEED_API_KEY')
    if (count) {
      const card = page.locator('.similar .answer').first()
      await card.locator('input').fill('0')
      await card.getByText('核对练习').click()
      await expect(card).toContainText('再试一次')
      await page.getByText('收起类似题目').click()
      await page.getByText('展开类似题目').click()
      await expect(card.locator('input')).toHaveValue('0')
    }
    await expect(answer).toHaveValue('21')
    await shot('05-讲解与类似题')
    await page.getByText('返回历史错题', { exact: false }).click()
    await expect(page.getByText(/已移出待订正筛选/)).toBeVisible()
    await expect(page.locator('.question-card')).toHaveCount(1)
    await expect.poll(async () => (await (await page.request.get(paperPath)).json()).questions.length).toBe(4)
  } finally {
    await server.stop()
  }
})
