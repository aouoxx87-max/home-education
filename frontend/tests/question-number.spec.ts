import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

test('离线合成回放：识别、校对、历史与学习共用正文，人工输入仍保留', async ({page, context, baseURL}) => {
  const external: string[] = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (/^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin) {
      external.push(url.origin)
      return route.abort()
    }
    return route.continue()
  })
  const dir = process.env.XINGYA_NUMBER_EVIDENCE
  const shot = async (name: string, element: Locator) => {
    if (!dir) return
    mkdirSync(dir, {recursive:true})
    await element.locator('img').evaluateAll(images => Promise.all(images.map(im => (im as HTMLImageElement).decode())))
    await element.screenshot({path:resolve(dir, name+'.png')})
  }
  const displays: string[]=[]
  await page.goto('/')
  await page.getByRole('button',{name:'一键体验'}).click()
  await page.getByText('上传第一道错题').click()
  await page.getByLabel('试卷图片').setInputFiles(resolve('public/vision-samples/page.png'))
  await page.getByRole('button',{name:'开始识别',exact:true}).click()
  const rows=page.locator('.select-row'), row=rows.first()
  await expect(rows).toHaveCount(3)
  const paperUrl=page.url()
  await expect(row.locator('strong')).toHaveText('第 7 题')
  displays.push(await row.locator('.doc-paragraph').first().innerText());await shot('01-result',row)
  await page.getByRole('button',{name:'校对第 7 题'}).click()
  const editor=page.locator('.editor'), stem=page.getByLabel('题干',{exact:true}).first()
  await expect(page.getByLabel('题号',{exact:true})).toHaveValue('7')
  displays.push(await stem.inputValue());await shot('02-review',editor)
  await page.getByRole('button',{name:'返回识别结果'}).click()
  await page.getByLabel('选择第 7 题').check()
  await page.getByRole('button',{name:'加入历史错题（1）'}).click()
  const card=page.locator('.question-card').first()
  await expect(card.locator('small')).toHaveText('第 7 题')
  displays.push(await card.locator('p').innerText());await shot('03-card',card)
  await card.click()
  const answer=page.locator('.answer').first()
  await expect(answer.getByRole('heading')).toHaveText('第 7 题')
  displays.push(await answer.locator('.doc-paragraph').first().innerText());await shot('04-learning',answer)
  expect.soft(displays.map(t => t.startsWith('如图'))).toEqual([true,true,true,true])
  await page.goto(paperUrl)
  await page.getByRole('button',{name:'校对第 7 题'}).click()
  await stem.fill('7. 如图，这是家长主动输入的原文。')
  await page.getByRole('button',{name:'确认校对'}).click()
  await expect(row.locator('.doc-paragraph').first()).toHaveText('7. 如图，这是家长主动输入的原文。')
  await page.reload();await page.getByRole('button',{name:'校对第 7 题'}).click()
  await expect(stem).toHaveValue('7. 如图，这是家长主动输入的原文。')
  await page.getByRole('button',{name:'返回识别结果'}).click()
  await page.getByRole('link',{name:'← 返回历史错题'}).click()
  await expect(card.locator('p')).toContainText('7. 如图，这是家长主动输入的原文。')
  await card.click()
  await expect(answer.locator('.doc-paragraph').first()).toHaveText('7. 如图，这是家长主动输入的原文。')
  await expect(page.locator('.m-top small')).not.toContainText('第 7 题')
  expect(external).toEqual([])
})
