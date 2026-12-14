import { expect, test, type Page } from '@playwright/test'
import { addProject, API, mockClone, freshApp, prompt, clickNewTask } from './helpers'

const run = (id: number, title: string, state: string, over = {}) => ({
  id: String(id), name: 'Tests', title, url: `https://github.com/me/fork/actions/runs/${id}`, state,
  branch: 'main', sha: 'abcdef1234567890', createdAt: new Date().toISOString(), ...over,
})
const list = (runs: unknown[], over = {}) => ({ forge: 'GitHub', project: 'me/fork', runs, hasMore: false, authenticated: true, ...over })
const rows = (page: Page) => page.locator('.ci-runs').getByRole('listitem')

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

async function openBrowser(page: Page, which?: 'last') {
  await clickNewTask(page, which)
  await page.getByRole('button', { name: /Address CI failure/ }).click()
}

test('lists runs with their outcome; ticking a failed run and pressing "Fix" fills the prompt for review', async ({ page }) => {
  await page.route('**/api/ci-runs', (route) => route.fulfill({ json: list([
    run(5, 'Break the build', 'failed'), run(4, 'Good change', 'passed'), run(3, 'Still going', 'pending'),
    run(2, 'Stopped', 'cancelled'), run(1, 'Not needed', 'skipped'),
  ]) }))
  await openBrowser(page)

  await expect(page.getByText('Choose CI runs to fix')).toBeVisible()
  await expect(page.getByText('GitHub me/fork')).toBeVisible()
  await expect(rows(page)).toHaveCount(5)
  for (const [i, name] of ['Failed', 'Passed', 'Not finished', 'Cancelled', 'Skipped'].entries()) {
    await expect(rows(page).nth(i).getByRole('img', { name })).toBeVisible()
  }
  // Every finished run that did not pass can be ticked (failed, cancelled, skipped), and the box is to the left of the title.
  await expect(page.getByRole('checkbox')).toHaveCount(3)
  await expect(rows(page).nth(1).getByRole('checkbox')).toHaveCount(0)
  await expect(rows(page).nth(2).getByRole('checkbox')).toHaveCount(0)
  const box = rows(page).first().getByRole('checkbox', { name: 'Select Break the build' })
  const link = rows(page).first().getByRole('link', { name: 'Break the build' })
  expect((await box.boundingBox())!.x + (await box.boundingBox())!.width).toBeLessThan((await link.boundingBox())!.x)
  await expect(link).toHaveAttribute('href', 'https://github.com/me/fork/actions/runs/5')
  await expect(link).toHaveAttribute('target', '_blank')

  // The one Fix button is below the list, and only works while something is ticked.
  const fix = page.getByRole('button', { name: 'Fix', exact: true })
  await expect(fix).toHaveCount(1)
  expect((await fix.boundingBox())!.y).toBeGreaterThan((await rows(page).last().boundingBox())!.y)
  await expect(fix).toBeDisabled()
  await box.check()
  await expect(fix).toBeEnabled()
  await box.uncheck()
  await expect(fix).toBeDisabled()

  await box.check()
  await fix.click()
  await expect(page.getByText('Choose CI runs to fix')).toBeHidden()
  await expect(prompt(page)).toHaveValue('The CI build is failing. Please investigate the failure, find the root cause and fix it. Failing run or log: "Tests" on branch main at commit abcdef1: Break the build\nhttps://github.com/me/fork/actions/runs/5\n')
})

test('runs ticked in both lists, including on a later page, are all named in the prompt in the order listed', async ({ page }) => {
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  await page.route('**/api/ci-runs', (route) => {
    const { ciUrl, page: n } = route.request().postDataJSON()
    if (ciUrl.includes('/up/')) return route.fulfill({ json: list([run(9, 'Upstream run', 'failed')]) })
    return route.fulfill({ json: n === 1 ? list([run(3, 'Newest', 'failed'), run(2, 'Unticked', 'failed')], { hasMore: true }) : list([run(1, 'Oldest', 'cancelled')]) })
  })
  await openBrowser(page, 'last')
  const fix = page.getByRole('button', { name: 'Fix', exact: true })

  // Ticked bottom first: the prompt still follows the lists.
  await page.getByRole('checkbox', { name: 'Select Upstream run' }).check()
  await page.getByRole('checkbox', { name: 'Select Newest' }).check()
  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(page.getByRole('checkbox', { name: 'Select Newest' })).toBeChecked()
  await page.getByRole('checkbox', { name: 'Select Oldest' }).check()
  await fix.click()

  const value = await prompt(page).inputValue()
  expect(value).toContain('there are 3, so please fix all of them.')
  expect(value).not.toContain('Unticked')
  expect([...value.matchAll(/actions\/runs\/(\d+)/g)].map((m) => m[1])).toEqual(['3', '1', '9'])
})

test('with an upstream, origin\'s runs are above upstream\'s, and one failing to load leaves the other', async ({ page }) => {
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  await page.route('**/api/ci-runs', (route) =>
    route.request().postDataJSON().ciUrl.includes('/up/')
      ? route.fulfill({ status: 400, json: { error: 'API rate limit exceeded' } })
      : route.fulfill({ json: list([run(1, 'Fork run', 'failed')]) }))
  await openBrowser(page, 'last')

  const origin = page.getByRole('region', { name: 'Origin CI runs' })
  const upstream = page.getByRole('region', { name: 'Upstream CI runs' })
  await expect(origin.getByText('Fork run')).toBeVisible()
  await expect(upstream.getByRole('alert')).toContainText('API rate limit exceeded')
  expect((await origin.boundingBox())!.y).toBeLessThan((await upstream.boundingBox())!.y)
})

test('the divider between origin and upstream can be dragged or moved with the keyboard, and stays put', async ({ page }) => {
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  await page.route('**/api/ci-runs', (route) => route.fulfill({ json: list([run(1, 'A run', 'failed')]) }))
  await openBrowser(page, 'last')

  const origin = page.getByRole('region', { name: 'Origin CI runs' })
  const divider = page.locator('.ci-runs').getByRole('separator')
  const height = async () => (await origin.boundingBox())!.height
  expect((await divider.boundingBox())!.height).toBe(3)
  const before = await height()

  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + 50, box.y + 1)
  await page.mouse.down()
  await page.mouse.move(box.x + 50, box.y + 101)
  await page.mouse.up()
  expect(Math.abs((await height()) - before - 100)).toBeLessThan(2)

  await divider.press('ArrowUp')
  expect(Math.abs((await height()) - before - 80)).toBeLessThan(2)

  await page.getByRole('button', { name: 'Cancel and choose a different task type' }).click()
  await page.getByRole('button', { name: /Address CI failure/ }).click()
  expect(Math.abs((await height()) - before - 80)).toBeLessThan(2)
})

test('"Load more" appends the next page without repeating runs', async ({ page }) => {
  await page.route('**/api/ci-runs', (route) => route.fulfill({ json: route.request().postDataJSON().page === 1
    ? list([run(2, 'Second', 'failed')], { hasMore: true })
    : list([run(2, 'Second', 'failed'), run(1, 'First', 'passed')]) }))
  await openBrowser(page)
  await expect(rows(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(rows(page)).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden()
})

test('says when there are no runs, survives switching tasks, and the cross cancels', async ({ page }) => {
  await page.route('**/api/ci-runs', (route) => route.fulfill({ json: list([], { authenticated: false, signIn: 'gh auth login' }) }))
  await openBrowser(page)
  await expect(page.getByText('No CI runs found.')).toBeVisible()
  await expect(page.locator('.ci-runs code')).toHaveText('gh auth login')

  await clickNewTask(page)
  await expect(page.getByText('What kind of task is this?')).toBeVisible()
  await page.locator('.task').first().click()
  await expect(page.getByText('Choose CI runs to fix')).toBeVisible()

  await page.getByRole('button', { name: 'Cancel and choose a different task type' }).click()
  await expect(page.getByText('What kind of task is this?')).toBeVisible()
})

test.describe('backend', () => {
  test('says the repository is unsupported when no host handles it', async ({ request }) => {
    const res = await request.post('/api/ci-runs', { headers: API, data: { ciUrl: 'file:///tmp/x' } })
    expect(res.status()).toBe(400)
    expect((await res.json()).error).toContain('not supported')
  })
  test('rejects a malformed request', async ({ request }) => {
    const res = await request.post('/api/ci-runs', { headers: API, data: { ciUrl: 'https://github.com/o/r', page: -1 } })
    expect(res.status()).toBe(400)
  })
})
