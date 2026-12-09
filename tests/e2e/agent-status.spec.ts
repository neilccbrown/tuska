import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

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

test('a signed-out Claude Code can be signed in from a button, and is checked again on return', async ({ page }) => {
  let asked = 0
  // Never let the request through: it would open a real terminal.
  await page.route('**/api/agent-sign-in', (route) => { asked++; return route.fulfill({ status: 204 }) })
  await reportAgent(page, { ok: false, problem: 'signed-out' })
  await status(page).getByRole('button', { name: 'Sign in (opens a terminal)' }).click()
  await expect.poll(() => asked).toBe(1)
  await expect(page.getByTestId('agent-problem-claude').getByRole('button', { name: 'Sign in (opens a terminal)' })).toBeVisible()

  await page.unroute('**/api/agent-check')
  await page.route('**/api/agent-check', (route) => route.fulfill({ json: { ok: true } }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(status(page)).toContainText('signed in.')
  await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sign in (opens a terminal)' })).toHaveCount(0)
})

test('a terminal that cannot be opened is reported beside the button', async ({ page }) => {
  await page.route('**/api/agent-sign-in', (route) => route.fulfill({ status: 500, json: { error: 'No terminal found.' } }))
  await reportAgent(page, { ok: false, problem: 'signed-out' })
  await status(page).getByRole('button', { name: 'Sign in (opens a terminal)' }).click()
  await expect(status(page)).toContainText('Could not open a terminal')
})

test('no sign-in button when the client is missing', async ({ page }) => {
  await reportAgent(page, { ok: false, problem: 'missing' })
  await expect(status(page)).toContainText('No AI client detected.')
  await expect(page.getByRole('button', { name: 'Sign in (opens a terminal)' })).toHaveCount(0)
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

test('a sign-in that expires while the app is open brings up the warning and button, which a working run clears', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'all well')
  const warning = page.getByTestId('agent-problem-claude')
  await expect(warning).toHaveCount(0)

  await ask(page, 'expire-midway', false)
  await expect(warning).toContainText('Claude Code is not signed in.')
  await expect(warning.getByRole('button', { name: 'Sign in (opens a terminal)' })).toBeVisible()

  await ask(page, 'back again')
  await expect(warning).toHaveCount(0)
})

test('an ordinary failed run raises no sign-in warning', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'please fail', false)
  await expect(page.getByText('Simulated failure')).toBeVisible()
  await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
})
