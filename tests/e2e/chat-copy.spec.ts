import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

test.beforeEach(async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
  await freshApp(page, request)
  await addProject(page)
})

test('right-clicking selected chat text offers Copy, which copies the selection', async ({ page }) => {
  await newTask(page)
  await ask(page, 'copy me please')
  const log = page.getByRole('log')
  const line = log.getByText('copy me please').first()

  // Nothing selected: no Copy menu.
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await line.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Copy' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Select the text, then right-click it.
  await line.dblclick()
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  expect(selected.trim()).not.toBe('')
  await line.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy' }).click()
  await expect(page.getByRole('menuitem', { name: 'Copy' })).toHaveCount(0)
  expect((await page.evaluate(() => navigator.clipboard.readText())).trim()).toBe(selected.trim())
})
