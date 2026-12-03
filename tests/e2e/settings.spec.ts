import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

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

test('the Prompts tab configures the Upload button centrally, with an optional per-project override', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const upload = page.getByRole('button', { name: 'Upload' })
  const send = page.getByRole('button', { name: 'Send' })
  const sendBox = await send.boundingBox()
  const uploadBox = await upload.boundingBox()
  expect(uploadBox!.y).toBeLessThan(sendBox!.y)

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(dialog.getByLabel('Upload button prompt (all projects)')).toHaveValue('Commit and push to main')
  await dialog.getByLabel('Upload button prompt (all projects)').fill('Ship it centrally')
  const override = dialog.getByRole('checkbox', { name: 'Override Upload button prompt in this project' })
  const overrideText = dialog.getByLabel('Upload button prompt for this project')
  await expect(overrideText).toBeDisabled()
  await override.check()
  await expect(overrideText).toBeEnabled()
  await overrideText.fill('Ship it here')
  await dialog.getByRole('button', { name: 'Close' }).click()

  await upload.click()
  await expect(page.getByText('Ship it here').first()).toBeVisible()
})

test('additional instructions are added to the agent system prompt, centrally or per project', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const reply = page.locator('.transcript')
  await ask(page, 'which instructions')
  await expect(reply).toContainText('Instructions: none')

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await dialog.getByLabel('Additional instructions (all projects)').fill('Use British spelling.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await ask(page, 'which instructions again')
  await expect(reply).toContainText('Instructions: Use British spelling.')

  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await dialog.getByRole('checkbox', { name: 'Override Additional instructions in this project' }).check()
  await dialog.getByLabel('Additional instructions for this project').fill('Be terse.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await ask(page, 'which instructions once more')
  await expect(reply).toContainText('Instructions: Be terse.')
})
