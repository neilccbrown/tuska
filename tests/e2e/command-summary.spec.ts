import { expect, test } from '@playwright/test'
import { addProject, API, ask, freshApp, newTask } from './helpers'

type P = import('@playwright/test').Page
const chip = (page: P) => page.locator('.item.tool .chip', { hasText: 'Bash' }).first()
const opened = (page: P) => page.locator('.item.tool.wide').first()

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await ask(page, 'hello')
})

test('opening a Bash call shows a high-level summary written on demand', async ({ page }) => {
  await expect(page.locator('.item.tool .summary')).toHaveCount(0) // nothing is generated while it is folded
  await chip(page).click()
  await expect(opened(page).locator('.summary')).toHaveText('Checking what ls reports')
  await expect(opened(page)).toContainText('$ ls')
})

test('the summary is kept, so it survives a reload', async ({ page, request }) => {
  await chip(page).click()
  await expect(opened(page).locator('.summary')).toHaveText('Checking what ls reports')
  await expect.poll(async () => (await (await request.get('/api/state', { headers: API })).text()).includes('Checking what ls reports')).toBe(true)
  await page.reload()
  await chip(page).click()
  await expect(opened(page).locator('.summary')).toHaveText('Checking what ls reports')
})

test('a Bash chip is colour-coded by what the command does', async ({ page }) => {
  await expect(chip(page)).toHaveAttribute('data-kind', 'search') // the fake agent runs `ls`
  await expect(chip(page)).toHaveClass(/kind-search/)
  await expect(chip(page)).toHaveAttribute('title', 'search') // hovering names the kind, not the command
})
