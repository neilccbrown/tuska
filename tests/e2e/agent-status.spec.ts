import { expect, test, type Page } from '@playwright/test'
import { freshApp } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))

const status = (page: Page) => page.getByTestId('agent-status')
/** Makes the backend report this result for the agent check, then reloads the first page. */
async function reportAgent(page: Page, result: object) {
  await page.route('**/api/agent-check', (route) => route.fulfill({ json: result }))
  await page.reload()
}

test('the first page says the AI client was found and signed in, with a cog to the AI settings', async ({ page }) => {
  await expect(status(page)).toContainText('Claude Code located and signed in.')
  await expect(status(page).locator('.ok')).toBeVisible()
  await page.getByTestId('agent-settings').click()
  await expect(page.getByRole('tab', { name: 'AI' })).toHaveAttribute('aria-selected', 'true')
})

test('with no AI client the first page says so, with a red triangle, an install link and the same cog', async ({ page }) => {
  await reportAgent(page, { ok: false, problem: 'missing' })
  await expect(status(page)).toContainText('No AI client detected.')
  await expect(status(page).locator('.warn')).toBeVisible()
  await expect(status(page).getByRole('link', { name: 'How to install it' })).toBeVisible()
  await page.getByTestId('agent-settings').click()
  await expect(page.getByRole('tab', { name: 'AI' })).toHaveAttribute('aria-selected', 'true')
})

test('an installed but signed-out client is reported as signed out', async ({ page }) => {
  await reportAgent(page, { ok: false, problem: 'signed-out' })
  await expect(status(page)).toContainText('not signed in')
  await expect(status(page).locator('.warn')).toBeVisible()
  await expect(status(page).getByRole('link')).toHaveCount(0)
})

test('nothing is shown while the check has not answered', async ({ page }) => {
  await page.route('**/api/agent-check', () => { /* never answers */ })
  await page.reload()
  await expect(page.getByTestId('no-projects')).toBeVisible()
  await expect(status(page)).toHaveCount(0)
})

test('the ordinary settings cog still opens on the first tab', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('tab', { name: 'Interface' })).toHaveAttribute('aria-selected', 'true')
})
