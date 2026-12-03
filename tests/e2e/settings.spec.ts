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
  await expect(dialog.getByRole('tab', { name: 'Interface' })).toHaveAttribute('aria-selected', 'true')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  await cog.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('the interface tab switches between light (default) and dark mode live and remembers it', async ({ page }) => {
  const html = page.locator('html')
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(255, 255, 255)')

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('radio', { name: 'Light mode' })).toBeChecked()
  await dialog.getByRole('radio', { name: 'Dark mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  expect(await bg()).toBe('rgb(13, 17, 23)')

  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')

  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('radio', { name: 'Light mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(255, 255, 255)')
})
