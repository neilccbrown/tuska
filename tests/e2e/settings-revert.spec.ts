import { expect, test } from '@playwright/test'
import { addProject, freshApp, openProjectSettings } from './helpers'
import { FIXTURE_URL } from './env'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('Revert sits left of Close, is disabled until something changes, and undoes changes since the dialog opened', async ({ page }) => {
  const html = page.locator('html')
  const cog = page.getByRole('button', { name: 'Settings', exact: true })
  await cog.click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  const revert = dialog.getByRole('button', { name: 'Revert' })
  const close = dialog.getByRole('button', { name: 'Close' })
  await expect(revert).toBeDisabled()
  expect((await revert.boundingBox())!.x).toBeLessThan((await close.boundingBox())!.x)

  // Changing something and changing it back by hand leaves nothing to revert.
  await dialog.getByRole('radio', { name: 'Dark mode' }).check()
  await expect(revert).toBeEnabled()
  await dialog.getByRole('radio', { name: 'Light mode' }).check()
  await expect(revert).toBeDisabled()

  await dialog.getByRole('radio', { name: 'Dark mode' }).check()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  const upload = dialog.getByLabel('Contribute button prompt (all projects)')
  await upload.fill('Something else')
  await revert.click()
  await expect(revert).toBeDisabled()
  await expect(dialog).toBeVisible()
  await expect(upload).toHaveValue('Commit and push to main')
  await expect(html).toHaveAttribute('data-theme', 'light')

  // Changes kept by closing are the new starting point next time.
  await upload.fill('Kept')
  await close.click()
  await cog.click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(revert).toBeDisabled()
  await upload.fill('Discarded')
  await revert.click()
  await expect(upload).toHaveValue('Kept')
  await page.reload()
  await cog.click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(upload).toHaveValue('Kept')
})

test('Revert undoes a project\'s settings, including its remotes', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  const revert = dialog.getByRole('button', { name: 'Revert' })
  await expect(revert).toBeDisabled()
  const target = dialog.getByRole('textbox', { name: 'Target branch for diff calculation' })
  await target.fill('origin/develop')
  await dialog.getByRole('tab', { name: 'Remotes' }).click()
  const origin = dialog.getByTestId('origin-url')
  const upstream = dialog.getByTestId('upstream-url')
  await upstream.fill('https://github.com/owner/repo.git')
  await upstream.blur()
  await origin.fill(`${FIXTURE_URL}/`)
  await dialog.getByTestId('origin-change').click()
  await expect(dialog.getByTestId('origin-message')).toBeVisible()
  await expect(origin).toHaveValue(`${FIXTURE_URL}/`)

  await revert.click()
  await expect(revert).toBeDisabled()
  await expect(origin).toHaveValue(FIXTURE_URL)
  await expect(upstream).toHaveValue('')
  await dialog.getByRole('tab', { name: 'Git', exact: true }).click()
  await expect(target).toHaveValue('origin/main') // what the wizard filled in
})

test('if the old origin cannot be reached, Revert says so and stays available', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Remotes' }).click()
  const origin = dialog.getByTestId('origin-url')
  await origin.fill(`${FIXTURE_URL}/`)
  await dialog.getByTestId('origin-change').click()
  await expect(dialog.getByTestId('origin-message')).toBeVisible()

  await page.route('**/api/change-origin', (route) => route.fulfill({ status: 500, json: { error: 'offline' } }))
  await dialog.getByRole('tab', { name: 'Git', exact: true }).click()
  const revert = dialog.getByRole('button', { name: 'Revert' })
  await revert.click()
  await expect(dialog.getByRole('alert')).toContainText('offline')
  await expect(origin).toHaveValue(FIXTURE_URL) // left in the box, ready to try again
  await expect(revert).toBeEnabled()
})
