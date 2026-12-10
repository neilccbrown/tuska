import { expect, test } from '@playwright/test'
import { addProject, freshApp, prompt, clickNewTask } from './helpers'

const pr = (n: number, title: string, over = {}) => ({
  id: String(n), key: `#${n}`, forge: 'github', title, url: `https://github.com/up/stream/pull/${n}`, state: 'open', draft: false,
  author: 'ann', assignees: [], assignedToMe: false, updatedAt: new Date().toISOString(), comments: 0, labels: [], ...over,
})
const list = (pulls: unknown[], over = {}) => ({ forge: 'github', forgeName: 'GitHub', project: 'up/stream', pulls, hasMore: false, authenticated: true, viewer: 'me', ...over })

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

test('"review a pull request" lists pull requests, bolds those assigned to you, and fills the prompt for review', async ({ page }) => {
  const requests: any[] = []
  await page.route('**/api/pulls', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: list([
      pr(12, 'Add caching', { assignees: ['me'], assignedToMe: true }),
      pr(9, 'Fix typo', { assignees: ['bob'] }),
      pr(8, 'Work in progress', { draft: true }),
    ]) })
  })
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()

  await expect(page.getByText('Choose a pull request to review')).toBeVisible()
  await expect(page.getByText('GitHub up/stream')).toBeVisible()
  const rows = page.locator('.pulls').getByRole('listitem')
  await expect(rows).toHaveCount(3)
  expect(requests[0]).toMatchObject({ state: 'open', page: 1, search: '' })

  const weight = (text: string) => rows.filter({ hasText: text }).locator('.title').evaluate((el) => getComputedStyle(el).fontWeight)
  expect(await weight('Add caching')).toBe('700')
  expect(await weight('Fix typo')).toBe('400')
  await expect(rows.filter({ hasText: 'Add caching' }).getByText('assigned to you')).toBeVisible()
  await expect(rows.filter({ hasText: 'Fix typo' }).getByText('assigned to bob')).toBeVisible()
  await expect(rows.filter({ hasText: 'Work in progress' }).getByText('draft')).toBeVisible()

  // Any pull request can be reviewed, not only those assigned to you.
  await rows.filter({ hasText: 'Fix typo' }).getByRole('button', { name: 'Review', exact: true }).click()
  await expect(page.getByText('Choose a pull request to review')).toBeHidden()
  const text = await prompt(page).inputValue()
  expect(text).toMatch(/^Please review the following pull request: #9 Fix typo \(by ann\)\nhttps:\/\/github\.com\/up\/stream\/pull\/9\n\n/)
  expect(text).toMatch(/high-level design decisions/)
  expect(text).toMatch(/do not post anything/)
})

test('search, state filter and "Load more" re-query; cancelling returns to the task types; errors are shown', async ({ page }) => {
  const requests: any[] = []
  await page.route('**/api/pulls', (route) => {
    const q = route.request().postDataJSON()
    requests.push(q)
    if (q.search === 'boom') return route.fulfill({ status: 500, json: { error: 'GitHub is down' } })
    if (q.state === 'all') return route.fulfill({ json: list([pr(3, 'Old one', { state: 'merged' })]) })
    return route.fulfill({ json: list([pr(q.page === 1 ? 1 : 2, q.page === 1 ? 'First' : 'Second')], { hasMore: q.page === 1 }) })
  })
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  const rows = page.locator('.pulls').getByRole('listitem')
  await expect(rows).toHaveCount(1)
  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(rows).toHaveCount(2)
  expect(requests.at(-1)).toMatchObject({ page: 2 })

  await page.getByLabel('Pull request state').selectOption('all')
  await expect(rows).toHaveCount(1)
  await expect(rows.getByText('merged')).toBeVisible()

  await page.getByLabel('Search pull requests').fill('boom')
  await expect(page.getByRole('alert')).toContainText('GitHub is down')

  await page.getByRole('button', { name: 'Cancel and choose a different task type' }).click()
  await expect(page.getByText('What kind of task is this?')).toBeVisible()
})

test('an empty list says so, and an anonymous listing says how to sign in', async ({ page }) => {
  await page.route('**/api/pulls', (route) => route.fulfill({ json: list([], { authenticated: false, viewer: undefined }) }))
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  await expect(page.getByText('No pull requests found.')).toBeVisible()
  await expect(page.locator('.pulls .sub code')).toHaveText('gh auth login')
})

test('the review prompt is configurable in Settings > Prompts, with Reset, and is used for new reviews', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  const box = dialog.getByLabel('Your own wording for the pull request review prompt')
  const reset = dialog.getByTestId('review-reset')
  await expect(box).toHaveValue(/high-level design decisions/)
  await expect(reset).toBeDisabled()
  await box.fill('Just check the tests.')
  await expect(reset).toBeEnabled()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tuska.reviewPrompt') ?? '""'))).toBe('Just check the tests.')
  await dialog.getByRole('button', { name: 'Close' }).first().click()

  await page.route('**/api/pulls', (route) => route.fulfill({ json: list([pr(4, 'Thing')]) }))
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(prompt(page)).toHaveValue(/\n\nJust check the tests\.\n\nSo that I can read your findings/)

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await reset.click()
  await expect(box).toHaveValue(/high-level design decisions/)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tuska.reviewPrompt') ?? '""'))).toBe('')
})

const list2 = list([pr(5, 'Add caching')])

/** Picks the pull request, adds the fake agent's magic word to the prompt and sends it. */
async function reviewWithComments(page: import('@playwright/test').Page) {
  await page.route('**/api/pulls', (route) => route.fulfill({ json: list2 }))
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(prompt(page)).toHaveValue(/<review-comments>/) // the fixed request for comments in a form the app can read
  // The built-in review text contains words the fake agent treats as magic (it would ask for approval), so keep the pull request and the format and reword the middle.
  const text = await prompt(page).inputValue()
  await prompt(page).fill(`${text.split('\n\n')[0]}\n\nReview it.\n\n${text.slice(text.indexOf('So that I can read'))}\n[review-comments]`)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  await prompt(page).press('Enter')
}

test('the agent\'s comments are offered as a draft review: remove some, send, and the GitHub page opens', async ({ page }) => {
  const filed: any[] = []
  await page.route('**/api/pulls/draft-review', (route) => {
    filed.push(route.request().postDataJSON())
    return route.fulfill({ json: { pageUrl: 'https://github.com/up/stream/pull/5/files', placed: 1, unplaced: 0 } })
  })
  await page.context().route('https://github.com/**', (route) => route.fulfill({ body: '<title>PR files</title>', contentType: 'text/html' }))
  await reviewWithComments(page)

  const draft = page.getByTestId('review-draft')
  await expect(draft).toBeVisible()
  await expect(draft).toContainText('Draft review of #5')
  await expect(draft).toContainText('2 comments') // the one without a file was dropped
  await expect(draft).toContainText('Looks reasonable overall.')
  await expect(draft.getByText('Why is this cached here?')).toBeVisible()

  // The user can leave a comment out before sending.
  await draft.getByRole('button', { name: 'Remove the comment on src/b.ts:10' }).click()
  await expect(draft).toContainText('1 comments')
  await expect(draft.getByText('This removed check is still needed.')).toBeHidden()

  const opened = page.context().waitForEvent('page')
  await draft.getByRole('button', { name: 'Send as draft review on GitHub' }).click()
  const tab = await opened
  expect(tab.url()).toBe('https://github.com/up/stream/pull/5/files')
  expect(filed).toEqual([{ url: 'https://github.com/up/stream/pull/5', summary: 'Looks reasonable overall.', comments: [{ path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'Why is this cached here?' }] }])

  await expect(draft.getByRole('status')).toContainText('Draft review created on GitHub')
  await expect(draft.getByRole('link', { name: /Open it on GitHub/ })).toHaveAttribute('href', 'https://github.com/up/stream/pull/5/files')
  await expect(draft.getByRole('button', { name: 'Send as draft review on GitHub' })).toBeHidden() // a second pending review would be refused
  await expect(draft.getByRole('button', { name: /Remove the comment/ })).toHaveCount(0)
})

test('a refused draft review shows why, keeps the comments, and can be sent again', async ({ page }) => {
  let attempts = 0
  await page.route('**/api/pulls/draft-review', (route) => {
    attempts++
    return attempts === 1
      ? route.fulfill({ status: 500, json: { error: 'You already have a pending review on this pull request.' } })
      : route.fulfill({ json: { pageUrl: 'https://github.com/up/stream/pull/5/files', placed: 1, unplaced: 1 } })
  })
  await page.context().route('https://github.com/**', (route) => route.fulfill({ body: '<title>PR files</title>', contentType: 'text/html' }))
  await reviewWithComments(page)
  const draft = page.getByTestId('review-draft')
  await draft.getByRole('button', { name: 'Send as draft review on GitHub' }).click()
  await expect(draft.getByRole('alert')).toContainText('already have a pending review')
  await expect(draft).toContainText('2 comments')

  await draft.getByRole('button', { name: 'Send as draft review on GitHub' }).click()
  await expect(draft.getByRole('status')).toContainText('1 comments were not on a line of the diff')
  await expect(draft.getByRole('alert')).toHaveCount(0)
})

test('the draft survives switching tasks, and is not offered for other kinds of task', async ({ page }) => {
  await reviewWithComments(page)
  await expect(page.getByTestId('review-draft')).toBeVisible()
  await clickNewTask(page)
  await expect(page.getByTestId('review-draft')).toBeHidden()
  await page.locator('.task').first().click()
  await expect(page.getByTestId('review-draft')).toBeVisible()
})

const mrItem = (n: number, title: string, over = {}) => pr(n, title, { key: `!${n}`, forge: 'gitlab', url: `https://gitlab.com/up/stream/-/merge_requests/${n}`, ...over })
const glList = (pulls: unknown[], over = {}) => list(pulls, { forge: 'gitlab', forgeName: 'GitLab', ...over })

test('a GitLab project lists merge requests (!numbers), and reviewing one offers a draft review on GitLab', async ({ page }) => {
  const filed: any[] = []
  await page.route('**/api/pulls', (route) => route.fulfill({ json: glList([mrItem(5, 'Add caching', { assignedToMe: true, assignees: ['me'] }), mrItem(4, 'Other')]) }))
  await page.route('**/api/pulls/draft-review', (route) => {
    filed.push(route.request().postDataJSON())
    return route.fulfill({ json: { pageUrl: 'https://gitlab.com/up/stream/-/merge_requests/5/diffs', placed: 2, unplaced: 0 } })
  })
  await page.context().route('https://gitlab.com/**', (route) => route.fulfill({ body: '<title>MR diffs</title>', contentType: 'text/html' }))
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  await expect(page.getByText('GitLab up/stream')).toBeVisible()
  const rows = page.locator('.pulls').getByRole('listitem')
  await expect(rows.filter({ hasText: '!5' })).toHaveCount(1)
  expect(await rows.filter({ hasText: 'Add caching' }).locator('.title').evaluate((el) => getComputedStyle(el).fontWeight)).toBe('700')
  await rows.filter({ hasText: 'Add caching' }).getByRole('button', { name: 'Review', exact: true }).click()
  await expect(prompt(page)).toHaveValue(/^Please review the following pull request: !5 Add caching \(by ann\)\nhttps:\/\/gitlab\.com\/up\/stream\/-\/merge_requests\/5\n/)

  const text = await prompt(page).inputValue()
  await prompt(page).fill(`${text.split('\n\n')[0]}\n\nReview it.\n\n${text.slice(text.indexOf('So that I can read'))}\n[review-comments]`)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  await prompt(page).press('Enter')
  const draft = page.getByTestId('review-draft')
  await expect(draft).toContainText('Draft review of !5')
  const opened = page.context().waitForEvent('page')
  await draft.getByRole('button', { name: 'Send as draft review on GitLab' }).click()
  expect((await opened).url()).toBe('https://gitlab.com/up/stream/-/merge_requests/5/diffs')
  expect(filed[0].url).toBe('https://gitlab.com/up/stream/-/merge_requests/5')
  await expect(draft.getByRole('status')).toContainText('Draft review created on GitLab')
  await expect(draft.getByRole('link', { name: /Open it on GitLab/ })).toBeVisible()
})

test('an anonymous GitLab listing offers to sign in from the app', async ({ page }) => {
  await page.route('**/api/pulls', (route) => route.fulfill({ json: glList([mrItem(1, 'Public one')], { authenticated: false, viewer: undefined, signInHost: 'https://gitlab.com' }) }))
  await clickNewTask(page)
  await page.getByRole('button', { name: /Review a pull request/ }).click()
  await expect(page.getByText('Public one')).toBeVisible()
  await expect(page.locator('.pulls .sub')).toContainText('anonymous')
  await expect(page.locator('.pulls .sub code')).toHaveCount(0) // not the `gh auth login` hint
})
