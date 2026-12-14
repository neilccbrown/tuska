import { expect, test, type Page } from '@playwright/test'
import { addProject, API, mockClone, freshApp, prompt, clickNewTask, newTask, ask } from './helpers'

const issue = (n: number, title: string, over = {}) => ({
  id: String(n), key: `#${n}`, title, url: `https://github.com/up/stream/issues/${n}`, state: 'open',
  labels: [{ name: 'bug', color: 'd73a4a' }], author: 'ann', updatedAt: new Date().toISOString(), comments: 2, ...over,
})
const list = (issues: unknown[], over = {}) => ({ tracker: 'github', trackerName: 'GitHub', project: 'up/stream', issues, hasMore: false, authenticated: true, ...over })

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

async function openBrowser(page: Page) {
  await clickNewTask(page)
  await page.getByRole('button', { name: /Fix ticket \/ issue/ }).click()
}

test('"fix ticket" lists the project\'s tickets; "Fix" fills the prompt for review', async ({ page }) => {
  const requests: any[] = []
  await page.route('**/api/issues', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: list([issue(12, 'Crash on save'), issue(9, 'Typo in docs')]) })
  })
  await openBrowser(page)

  await expect(page.getByText('Choose a ticket to fix')).toBeVisible()
  await expect(page.getByText('GitHub up/stream')).toBeVisible()
  await expect(page.locator('.issues').getByRole('listitem')).toHaveCount(2)
  expect(requests[0]).toMatchObject({ state: 'open', page: 1, search: '' })

  await page.locator('.issues').getByRole('listitem').filter({ hasText: 'Crash on save' }).getByRole('button', { name: 'Fix', exact: true }).click()
  await expect(page.getByText('Choose a ticket to fix')).toBeHidden()
  await expect(prompt(page)).toHaveValue('Please fix the following issue: #12 Crash on save\nhttps://github.com/up/stream/issues/12\n')
})

test('search and state filter re-query, and "Load more" appends the next page', async ({ page }) => {
  const requests: any[] = []
  await page.route('**/api/issues', (route) => {
    const q = route.request().postDataJSON()
    requests.push(q)
    if (q.search === 'crash') return route.fulfill({ json: list([issue(12, 'Crash on save')]) })
    if (q.state === 'closed') return route.fulfill({ json: list([issue(3, 'Old bug', { state: 'closed' })]) })
    return route.fulfill({ json: list(q.page === 1 ? [issue(1, 'First')] : [issue(2, 'Second')], { hasMore: q.page === 1 }) })
  })
  await openBrowser(page)
  await expect(page.locator('.issues').getByRole('listitem')).toHaveCount(1)

  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(page.locator('.issues').getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden()
  expect(requests.at(-1)).toMatchObject({ page: 2 })

  await page.getByLabel('Search tickets').fill('crash')
  await expect(page.locator('.issues').getByRole('listitem')).toHaveCount(1)
  await expect(page.getByText('Crash on save')).toBeVisible()
  expect(requests.at(-1)).toMatchObject({ search: 'crash', page: 1 })

  await page.getByLabel('Search tickets').fill('')
  await page.getByLabel('Ticket state').selectOption('closed')
  await expect(page.getByText('Old bug')).toBeVisible()
  await expect(page.getByText('closed', { exact: true })).toBeVisible()
})

test('an anonymous GitLab listing says which command signs in', async ({ page }) => {
  await page.route('**/api/issues', (route) => route.fulfill({ json: list([issue(7, 'A GitLab ticket')], {
    tracker: 'gitlab', trackerName: 'GitLab', project: 'grp/sub/proj', authenticated: false, signIn: 'glab auth login --hostname git.example.org',
  }) }))
  await openBrowser(page)
  await expect(page.getByText('A GitLab ticket')).toBeVisible()
  await expect(page.locator('.sub')).toContainText('GitLab grp/sub/proj')
  await expect(page.locator('.sub code')).toHaveText('glab auth login --hostname git.example.org')
})

test('shows an error, and the cross cancels back to choosing a task type', async ({ page }) => {
  await page.route('**/api/issues', (route) => route.fulfill({ status: 400, json: { error: 'API rate limit exceeded' } }))
  await openBrowser(page)
  await expect(page.getByRole('alert')).toContainText('API rate limit exceeded')

  await page.getByRole('button', { name: 'Cancel and choose a different task type' }).click()
  await expect(page.getByText('What kind of task is this?')).toBeVisible()
  await expect(page.getByText('or enter a free text prompt below')).toBeVisible()
  await expect(prompt(page)).toBeVisible()
  await expect(page.getByRole('button', { name: /Fix ticket \/ issue/ })).toBeVisible()
})

test('"Edit a file directly" opens the new task\'s own file view', async ({ page }) => {
  await clickNewTask(page)
  await page.getByRole('button', { name: /Edit a file directly/ }).click()
  await expect(page.getByRole('button', { name: 'Close file view' })).toBeVisible()
  await expect(page.getByText('What kind of task is this?')).toHaveCount(0)
})

test('typing in the picker\'s free text box starts a free text task', async ({ page }) => {
  await clickNewTask(page)
  await expect(page.getByRole('button', { name: /Address CI failure/ })).toBeVisible()
  await prompt(page).fill('hello there')
  await expect(prompt(page)).toHaveValue('hello there')
})

test('the prompt box does not move when typing turns the new task into a free text task', async ({ page }) => {
  await clickNewTask(page)
  await expect(page.getByRole('button', { name: /Address CI failure/ })).toBeVisible()
  const before = await prompt(page).boundingBox()
  await prompt(page).fill('h')
  await expect(page.getByRole('button', { name: /Address CI failure/ })).toBeHidden()
  expect(await prompt(page).boundingBox()).toEqual(before)
})

test('emptying an unsent prompt brings the task choices back', async ({ page }) => {
  const choice = page.getByRole('button', { name: /Address CI failure/ })
  await clickNewTask(page)
  // After typing, deleted with the keyboard.
  await prompt(page).pressSequentially('hi')
  await expect(choice).toBeHidden()
  await prompt(page).press('Backspace')
  await expect(choice).toBeHidden()
  await prompt(page).press('Backspace')
  await expect(choice).toBeVisible()
  await expect(prompt(page)).toBeFocused()
  // After picking a choice.
  await page.route('**/api/ci-runs', (route) => route.fulfill({ json: { project: 'o/r', hasMore: false, runs: [{ id: '1', name: 'Tests', url: 'https://github.com/o/r/actions/runs/1', state: 'failed', createdAt: '' }] } }))
  await choice.click()
  await page.getByRole('checkbox', { name: 'Select Tests' }).check()
  await page.getByRole('button', { name: 'Fix', exact: true }).click()
  await expect(prompt(page)).toHaveValue(/^The CI build is failing/)
  await prompt(page).fill('')
  await expect(choice).toBeVisible()
  // And the box still starts a free text task afterwards.
  await prompt(page).pressSequentially('again')
  await expect(choice).toBeHidden()
  await expect(prompt(page)).toHaveValue('again')
})

test('emptying the prompt after sending does not bring the task choices back', async ({ page }) => {
  await newTask(page)
  await ask(page, 'implement the thing')
  await prompt(page).fill('more')
  await prompt(page).fill('')
  await expect(page.getByText('What kind of task is this?')).toHaveCount(0)
})

test('the choice survives switching to another task and back', async ({ page }) => {
  await page.route('**/api/issues', (route) => route.fulfill({ json: list([issue(1, 'Only one')]) }))
  await openBrowser(page)
  await expect(page.getByText('Choose a ticket to fix')).toBeVisible()
  await clickNewTask(page)
  await expect(page.getByText('What kind of task is this?')).toBeVisible()
  await page.locator('.task').first().click()
  await expect(page.getByText('Choose a ticket to fix')).toBeVisible()
})

test('with an upstream, tickets come from upstream by default and a dropdown switches to origin', async ({ page }) => {
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  const requests: any[] = []
  await page.route('**/api/issues', (route) => {
    const q = route.request().postDataJSON()
    requests.push(q)
    return route.fulfill({ json: list([issue(1, q.repoUrl.includes('/up/') ? 'Upstream ticket' : 'Fork ticket')]) })
  })
  await clickNewTask(page, 'last')
  await page.getByRole('button', { name: /Fix ticket \/ issue/ }).click()

  await expect(page.getByText('Upstream ticket')).toBeVisible()
  expect(requests[0].repoUrl).toBe('https://github.com/up/stream.git')
  const source = page.getByLabel('Ticket source')
  await expect(source).toHaveValue('0')
  await expect(source.locator('option')).toHaveText(['Upstream', 'Origin'])

  await source.selectOption({ label: 'Origin' })
  await expect(page.getByText('Fork ticket')).toBeVisible()
  expect(requests.at(-1).repoUrl).toBe('https://github.com/me/fork.git')
})

test('no source dropdown when the project has no upstream', async ({ page }) => {
  await page.route('**/api/issues', (route) => route.fulfill({ json: list([issue(1, 'Only one')]) }))
  await openBrowser(page)
  await expect(page.getByText('Only one')).toBeVisible()
  await expect(page.getByLabel('Ticket source')).toHaveCount(0)
})

test.describe('backend', () => {
  test('says the repository is unsupported when no tracker handles it', async ({ request }) => {
    const res = await request.post('/api/issues', { headers: API, data: { repoUrl: 'file:///tmp/x' } })
    expect(res.status()).toBe(400)
    expect((await res.json()).error).toContain('not supported')
  })
  test('rejects a malformed request', async ({ request }) => {
    const res = await request.post('/api/issues', { headers: API, data: { repoUrl: 'https://github.com/o/r', page: -1 } })
    expect(res.status()).toBe(400)
  })
  test('refuses requests without the app header', async ({ request }) => {
    expect((await request.post('/api/issues', { data: { repoUrl: 'https://github.com/o/r' } })).status()).toBe(403)
  })
})
