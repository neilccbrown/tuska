import { expect, test } from '@playwright/test'
import { freshApp } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('the cog at the bottom left opens a settings dialog, which closes again', async ({ page }) => {
  const cog = page.getByRole('button', { name: 'Settings' })
  const box = await cog.boundingBox()
  const viewport = page.viewportSize()!
  expect(box!.x).toBeLessThan(80)
  expect(box!.y).toBeGreaterThan(viewport.height - 80)

  await cog.click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('There are no settings yet')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  await cog.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})
