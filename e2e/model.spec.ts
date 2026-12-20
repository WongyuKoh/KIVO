import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app'
import { Vault } from '../server/vault'
import { fakeCli } from '../tests/fakeCli'

let dir: string
let server: Server
let readCalls: Awaited<ReturnType<typeof fakeCli>>

test.beforeEach(async ({ page }) => {
  dir = await mkdtemp(join(tmpdir(), 'kivo-model-'))
  await writeFile(join(dir, '가이드.md'), '제외할 문서')
  await writeFile(join(dir, '회의록.md'), '공개 일정은 금요일입니다.')
  readCalls = await fakeCli(dir)
  server = createApp(new Vault(dir), '').listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  await page.goto('http://127.0.0.1:' + address.port)
  await expect(page.locator('article h1')).toHaveText('가이드')
})

test.afterEach(async () => {
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true })
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function openPanel(page: Page) {
  const open = button(page, 'AI 질문 및 문서 정보')
  if (await open.isVisible()) await open.click()
  return page.getByRole('button', { name: /Codex CLI/ })
}

test('모델을 바꿔도 선택한 문서와 질문을 유지하고 보내기를 눌러야 새 모델로 실행한다', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/ask')) requests.push(request.url())
  })
  const panel = await openPanel(page)
  await expect(panel).toContainText('GPT-6.3 Astra · Ultra')
  const input = page.getByLabel('문서에 질문')
  await input.fill('공개 일정')
  await input.press('Enter')
  await page.locator('.candidate').filter({ hasText: '회의록' }).click()
  await button(page, '가이드 제외').click()
  await panel.click()
  const dialog = page.getByRole('dialog', { name: '설정' })
  const model = dialog.getByRole('combobox', { name: 'AI 모델' })
  const effort = dialog.getByRole('combobox', { name: '추론 강도' })
  await expect(model).toHaveValue('gpt-6.3-astra')
  await expect(model.locator('option')).toHaveCount(9)
  await expect(effort).toHaveValue('ultra')
  await effort.selectOption('persistent')
  await model.selectOption('gpt-6.2-sol')
  await expect(effort).toHaveValue('ultra')
  await expect(effort.locator('option')).toHaveCount(6)
  await model.selectOption('gpt-6-luna')
  await expect(effort).toHaveValue('max')
  await expect(effort.locator('option')).toHaveCount(5)
  await effort.selectOption('medium')
  await model.selectOption('gpt-5.6-luna')
  await expect(effort).toHaveValue('medium')
  await dialog.getByRole('button', { name: '닫기' }).click()
  await expect(panel).toContainText('GPT-5.6 Luna · Medium')
  await expect(input).toHaveValue('공개 일정')
  await input.press('Enter')
  expect(requests).toHaveLength(0)
  expect(await readCalls()).toHaveLength(0)

  await button(page, 'AI에게 보내기').click()
  await expect(page.locator('.answer p')).toContainText('금요일입니다.')
  const calls = await readCalls()
  expect(calls).toHaveLength(1)
  const [{ args, input: prompt }] = calls
  expect(args[args.indexOf('--model') + 1]).toBe('gpt-5.6-luna')
  expect(args).toContain('model_reasoning_effort="medium"')
  expect(prompt).toContain('공개 일정은 금요일입니다.')
  expect(prompt).not.toContain('제외할 문서')

  await page.locator('.answer button').click()
  await expect(page.locator('article h1')).toHaveText('회의록')
  await expect(await openPanel(page)).toContainText('GPT-5.6 Luna · Medium')
  await page.reload()
  await expect(page.locator('article h1')).toHaveText('회의록')
  await (await openPanel(page)).click()
  await expect(model).toHaveValue('gpt-5.6-luna')
  await expect(effort).toHaveValue('medium')
  expect(requests).toHaveLength(1)
})

test('320px 설정에서도 모델을 고를 수 있고 잘못 저장된 조합은 기본값으로 복구한다', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    localStorage.setItem('kivo.aiSelection', JSON.stringify({ model: 'gpt-6-luna', effort: 'ultra' }))
  })
  await page.reload()
  await button(page, '사이드바 열기').click()
  await button(page, '설정').click()
  const dialog = page.getByRole('dialog')
  const model = dialog.getByRole('combobox', { name: 'AI 모델' })
  const effort = dialog.getByRole('combobox', { name: '추론 강도' })
  await expect(model).toHaveValue('gpt-6.3-astra')
  await expect(effort).toHaveValue('ultra')
  await model.selectOption('gpt-6.1-terra')
  await effort.selectOption('high')
  for (const field of [model, effort]) {
    await expect(field).toBeInViewport({ ratio: 1 })
    expect(await field.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  }
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: '닫기' }).click()
  await button(page, '사이드바 닫기').click()
  await expect(await openPanel(page)).toContainText('GPT-6.1 Terra · High')
  expect(await readCalls()).toHaveLength(0)
})
