import { expect, test, type Page } from '@playwright/test'

async function openSchool(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '历史错题' })).toBeVisible()
}

test('直接进入首页，刷新复用会话并保留个人信息', async ({ page }) => {
  const methods: string[] = []
  page.on('request', r => {
    if (r.url().endsWith('/api/session')) methods.push(r.method())
  })
  await openSchool(page)
  await expect(page.locator('.m-top strong')).toContainText('笑笑错题本')
  await page.reload()
  await page.getByRole('button', { name: '个人信息' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('小星同学 · 三年级')
  await expect(dialog).toContainText('最近上传的三张原图')
  await expect(dialog).toContainText('按浏览器的试卷库隔离')
  await expect(dialog.getByText(/登录/)).toHaveCount(0)
  expect(methods).toEqual(['GET', 'POST', 'GET'])
})

test('语文和英语各栏目加载对应接口和题目', async ({ page }) => {
  const requests = new Set<string>()
  page.on('response', (response) => {
    if (response.ok()) requests.add(new URL(response.url()).pathname)
  })
  await openSchool(page)
  for (const [subject, slug, question] of [
    ['语文', 'chinese', '“假期”中的“假”读什么？'],
    ['英语', 'english', '下面哪个单词表示“兔子”？'],
  ]) {
    await page.getByRole('button', { name: subject }).click()
    const menu = page.getByRole('navigation', { name: subject + '学习菜单' })
    await expect(menu.getByRole('button')).toHaveText([
      '历史错题',
      '最近练习',
      '近期考试',
      slug === 'math' ? '错题上传' : '每日总结',
    ])
    await expect(page.getByRole('listitem')).toHaveCount(6)
    await expect(page.getByText(question)).toBeVisible()
    for (const section of ['最近练习', '近期考试']) {
      await menu.getByText(section).click()
      await expect(page.getByRole('heading', { name: section })).toBeVisible()
      const records = page.locator('summary')
      await expect(records).toHaveCount(2)
      await expect(records.first()).toContainText(subject)
      await records.first().click()
      await page.getByText('去订正').first().click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.getByRole('button', { name: '关闭' }).click()
    }
    await menu.getByText('每日总结').click()
    await page.getByText('查看历史错题').click()
    await expect(page.getByRole('heading', { name: '历史错题' })).toBeVisible()
    for (const path of ['mistakes', 'practice', 'exams', 'daily-summary']) {
      expect(requests.has(`/api/subjects/${slug}/${path}`)).toBe(true)
    }
  }
})

async function openMathSummary(page: Page) {
  await page.getByRole('button', { name: '家长总结' }).click()
  await page.locator('.subject-row').filter({ hasText: '数学' }).click()
}

test('按知识点筛选，订正后同步到已掌握、今日目标和每日总结', async ({ page }) => {
  await openSchool(page)
  await page.getByRole('button', { name: '语文' }).click()
  await page.getByLabel('筛选知识点').selectOption('词语')
  await expect(page.getByRole('listitem')).toHaveCount(2)
  await page.getByText('去订正').first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /本/ }).click()
  await expect(dialog).toContainText('再选一次')
  await dialog.getByRole('button', { name: /条/ }).click()
  await expect(dialog).toContainText('细长')
  await dialog.getByText('完成').click()
  await page.getByRole('button', { name: /^已掌握.*1/ }).click()
  await expect(page.getByRole('listitem')).toHaveCount(1)
  await expect(page.getByText('三科共订正 1 / 3 题')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '语文' }).click()
  await page.getByRole('button', { name: '每日总结' }).click()
  await expect(page.getByRole('listitem')).toContainText('弯弯的小河')
  await page.getByText('已掌握').click()
  await expect(dialog).toContainText('细长')
})

test('小屏学科导航和订正弹窗无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await openSchool(page)
  await page.getByRole('button', { name: '语文' }).click()
  await page.getByRole('button', { name: '开始订正' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '英语' }).click()
  await expect(page.getByText('下面哪个单词表示“兔子”？')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.getByRole('button', { name: '家长总结' }).click()
  await expect(page.getByText('小星同学今天还没有订正记录。')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('迁移旧订正记录，分科保存同一题号的进度', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'xingya.solved.计算：36 + 24 ÷ 6 =（　）',
      new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }),
    )
  })
  await openSchool(page)
  await expect(page.locator('.question-card')).toHaveCount(0)
  await page.getByText('更多', { exact: true }).click()
  await page.getByRole('button', { name: '最近练习', exact: true }).click()
  await expect(page.locator('main summary')).toHaveCount(2)
  await openMathSummary(page)
  await expect(page.getByRole('listitem').first()).toContainText('已掌握')
  await page.getByRole('button', { name: '语文' }).click()
  await expect(page.getByRole('listitem').first()).toContainText('去订正')
  await page.getByText('开始订正').click()
  await page.getByRole('dialog').getByText('jià').click()
  await page.getByText('完成').click()
  await expect(page.getByText('三科共订正 2 / 3 题')).toBeVisible()
  for (const [subject, prompt] of [
    ['语文', '假期'],
    ['数学', '36 + 24'],
  ]) {
    await page.getByRole('button', { name: subject }).click()
    if (subject === '数学') await openMathSummary(page)
    else await page.getByRole('button', { name: '每日总结' }).click()
    await expect(page.getByRole('listitem')).toHaveCount(1)
    await expect(page.getByRole('listitem')).toContainText(prompt)
  }
  await page.getByRole('button', { name: '英语' }).click()
  await page.getByRole('button', { name: '每日总结' }).click()
  await expect(page.getByText('查看历史错题')).toBeVisible()
})

test('加载失败可以重试，会话到期后自动回到原学科栏目', async ({ page }) => {
  await openSchool(page)
  await page.route('**/subjects/english/mistakes', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await page.getByRole('button', { name: '英语' }).click()
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.getByRole('listitem')).toHaveCount(6)
  await page.context().clearCookies()
  await page.getByRole('button', { name: '近期考试' }).click()
  await expect(page.getByRole('heading', {name: '近期考试'})).toBeVisible()
  await expect(page.locator('main summary').first()).toContainText('英语')
})

test('家长总结与三科同级，按科目汇总当天的订正并可查看详情', async ({ page }) => {
  await page.addInitScript(() => {
    const today = new Date().toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    localStorage.setItem('xingya.solved.math.1', today)
    localStorage.setItem('xingya.solved.chinese.1', '2000/01/01')
    localStorage.setItem('xingya.solved.english.1', today)
    localStorage.setItem('xingya.solved.english.2', today)
  })
  await openSchool(page)
  const nav = page.getByRole('navigation', { name: '学科与家长总结' })
  await expect(nav.getByRole('button')).toHaveText(['数学', '语文', '英语', '家长总结'])
  const summary = nav.getByRole('button', { name: '家长总结' })
  await summary.click()
  await expect(summary).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(page.getByText('小星同学今天共订正了 3 道错题。')).toBeVisible()
  const rows = page.getByRole('region', { name: '各科订正情况' }).getByRole('button')
  await expect(rows).toHaveText([/数学.*已订正 1 题/, /语文.*已订正 0 题/, /英语.*已订正 2 题/])
  await rows.last().click()
  await expect(page.getByRole('heading', { name: '每日总结' })).toBeVisible()
  await expect(page.getByRole('listitem')).toHaveCount(2)
  await expect(nav.getByText('英语')).toHaveAttribute('aria-current', 'true')
  await summary.click()
  await nav.getByText('语文').click()
  await expect(page.getByRole('heading', { name: '历史错题' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '语文学习菜单' })).toBeVisible()
})

test('数学不展示预设错题，更多保留练习和考试记录', async ({ page }) => {
  await openSchool(page)
  for (const name of ['最近练习', '近期考试']) {
    await page.getByText('更多', { exact: true }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await expect(page.locator('main summary')).toHaveCount(2)
    await page.getByRole('button', { name: '数学', exact: true }).click()
  }
  await expect(page.getByText('上传第一道错题')).toBeVisible()
  await expect(page.getByRole('complementary')).toHaveCount(0)
})

test('桌面三科与家长总结统一品牌，保留原导航', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await openSchool(page)
  const nav = page.getByRole('navigation', { name: '学科与家长总结' })
  for (const name of ['数学', '语文', '英语', '家长总结']) {
    const tab = nav.getByRole('button', { name, exact: true })
    await tab.click()
    await expect(tab).toHaveAttribute('aria-current', 'true')
    await expect(page.getByRole('heading', { name: name === '家长总结' ? name : '历史错题' })).toBeVisible()
    await expect(page).toHaveTitle('笑笑错题本')
    await expect(page.getByRole('img', { name: '笑笑错题本' })).toBeInViewport()
    await expect(page.locator('body')).not.toContainText(/星芽|学园|登录/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1360)
  }
})
