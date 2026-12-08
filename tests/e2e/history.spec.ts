import { expect, test, type Page } from '@playwright/test'
import { addProject, chooseFreeText, clickNewTask, freshApp, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))

async function openProjectHistory(page: Page) {
  await page.locator('.project-row', { hasText: 'origin' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Git history…' }).click()
}

const commit = (sha: string, parents: string[], subject: string, refs: object[] = []) =>
  ({ sha: sha.repeat(40), parents: parents.map((p) => p.repeat(40)), author: 'Ada', date: '2020-01-02T03:04:05Z', subject, refs })
/** A merge of a side branch, newest first. */
const MERGED = [
  commit('d', ['c', 'b'], 'Merge side', [{ name: 'main', kind: 'branch', current: true }, { name: 'v1', kind: 'tag' }]),
  commit('c', ['a'], 'Work on main'),
  commit('b', ['a'], 'Work on side', [{ name: 'origin/side', kind: 'remote' }]),
  commit('a', [], 'Start'),
]

test('Git history… in the project menu shows the repository’s commits, and a commit’s changed files', async ({ page }) => {
  await addProject(page)
  await openProjectHistory(page)
  const list = page.getByRole('list', { name: 'Project history' })
  const init = list.getByRole('button', { name: /init/ })
  await expect(init).toBeVisible({ timeout: 30000 })
  await expect(init.locator('.ref')).not.toHaveCount(0)
  await expect(init.locator('circle')).toHaveCount(1)

  await init.click()
  const detail = page.getByRole('region', { name: 'Selected commit' })
  await expect(detail.getByRole('listitem')).toContainText('README.md')
  await expect(detail.getByRole('listitem')).toContainText('Added')
  await detail.getByRole('button', { name: 'AI summary' }).click()
  await expect(detail.getByRole('region', { name: 'AI summary' })).toContainText('Fake summary of init, touching 1 file(s).', { timeout: 30000 })
  await detail.getByRole('button', { name: 'Close commit details' }).click()
  await expect(detail).toBeHidden()

  await page.getByRole('button', { name: 'Close history view' }).click()
  await expect(list).toBeHidden()
})

test('draws branches and merges, with labels, and moves between commits with the arrow keys', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits: MERGED, truncated: true } }))
  await openProjectHistory(page)
  const rows = page.getByRole('list', { name: 'Project history' }).getByRole('button')
  await expect(rows).toHaveCount(4)
  await expect(page.getByText('latest 4 commits')).toBeVisible()
  await expect(rows.nth(0).locator('.ref')).toHaveText(['main', 'v1'])
  await expect(rows.nth(2).locator('.ref[data-kind="remote"]')).toHaveText('origin/side')
  // The side branch's dot is one lane to the right of the others.
  const xs = await rows.locator('circle').evaluateAll((dots) => dots.map((d) => Number(d.getAttribute('cx'))))
  expect(xs[0]).toBe(xs[1])
  expect(xs[3]).toBe(xs[0])
  expect(xs[2]).toBeGreaterThan(xs[0])

  await rows.nth(0).focus()
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await page.keyboard.press('End')
  await expect(rows.nth(3)).toBeFocused()
  await page.keyboard.press('ArrowDown') // already last: stays
  await expect(rows.nth(3)).toBeFocused()
})

test('commits that are only local have a grey row and say so', async ({ page }) => {
  await addProject(page)
  const commits = MERGED.map((c, i) => ({ ...c, localOnly: i === 0 }))
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits, truncated: false } }))
  await openProjectHistory(page)
  const rows = page.getByRole('list', { name: 'Project history' }).getByRole('button')
  const background = (i: number) => rows.nth(i).evaluate((el) => getComputedStyle(el).backgroundColor)
  await expect(rows.nth(0)).toHaveAccessibleName(/Only local/)
  await expect(rows.nth(1)).not.toHaveAccessibleName(/Only local/)
  expect(await background(1)).toBe('rgba(0, 0, 0, 0)')
  expect(await background(0)).toBe('rgb(230, 232, 235)')
  // Selecting it still shows the selection colour.
  await rows.nth(0).click()
  await expect.poll(() => background(0)).toBe('rgb(219, 234, 254)')
})

test('the VDU theme keeps commits as plain rows, with its own colour for local ones', async ({ page }) => {
  await addProject(page)
  const commits = MERGED.map((c, i) => ({ ...c, localOnly: i === 0 }))
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits, truncated: false } }))
  await openProjectHistory(page)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'vdu'))
  const rows = page.getByRole('list', { name: 'Project history' }).getByRole('button')
  await expect(rows.nth(0)).toHaveCSS('background-color', 'rgb(31, 42, 34)')
  await expect(rows.nth(1)).toHaveCSS('border-top-width', '0px')
  await expect(rows.nth(1)).toHaveCSS('text-transform', 'none')
})

test('a slow answer about an earlier commit does not replace the one picked since', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits: MERGED, truncated: false } }))
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/commit', async (route) => {
    const first = route.request().postDataJSON().sha === 'd'.repeat(40)
    if (first) await held
    await route.fulfill({ json: { subject: '', body: '', files: [{ status: 'M', path: first ? 'old.txt' : 'new.txt' }], truncated: false } })
  })
  await openProjectHistory(page)
  await page.getByRole('button', { name: /Merge side/ }).click()
  await page.getByRole('button', { name: /Start/ }).click()
  const detail = page.getByTestId('commit-detail')
  await expect(detail).toContainText('new.txt')
  const late = page.waitForResponse((r) => r.url().endsWith('/api/commit'))
  release()
  await late
  await expect(detail).not.toContainText('old.txt')
})

test('a commit shows its whole message before its files, and an AI summary when asked', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits: MERGED, truncated: false } }))
  await page.route('**/api/commit', (route) => route.fulfill({ json: { subject: 'x', body: 'Why it was done.\n\n<b>not markup</b>', files: [{ status: 'M', path: 'a.txt' }], truncated: false } }))
  const asked: { sha: string; harness: string }[] = []
  await page.route('**/api/commit-summary', (route) => {
    asked.push(route.request().postDataJSON())
    return asked.length === 1 ? route.fulfill({ status: 500, json: { error: 'model busy' } }) : route.fulfill({ json: { summary: 'It **did** a thing.' } })
  })
  await openProjectHistory(page)
  await page.getByRole('button', { name: /Merge side/ }).click()
  const detail = page.getByTestId('commit-detail')
  await expect(detail.getByTestId('commit-body')).toHaveText('Why it was done.\n\n<b>not markup</b>', { useInnerText: true })
  const above = await detail.getByTestId('commit-body').boundingBox()
  expect(above!.y).toBeLessThan((await detail.getByText('a.txt').boundingBox())!.y)
  expect(asked).toHaveLength(0) // nothing is spent until asked

  const button = detail.getByRole('button', { name: 'AI summary' })
  await button.click()
  await expect(detail.getByRole('alert')).toContainText('model busy')
  await button.click() // try again
  const summary = detail.getByRole('region', { name: 'AI summary' })
  await expect(summary.locator('strong')).toHaveText('did')
  await expect(button).toHaveCount(0)
  expect(asked[1]).toMatchObject({ sha: 'd'.repeat(40), harness: 'claude' })

  // Each commit has its own, and coming back does not ask again.
  await page.getByRole('button', { name: /Start/ }).click()
  await expect(button).toBeVisible()
  await expect(summary).toHaveCount(0)
  await page.getByRole('button', { name: /Merge side/ }).click()
  await expect(summary).toBeVisible()
  expect(asked).toHaveLength(2)
})

test('a summary that arrives late stays with its own commit', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits: MERGED, truncated: false } }))
  await page.route('**/api/commit', (route) => route.fulfill({ json: { subject: 'x', body: '', files: [], truncated: false } }))
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/commit-summary', async (route) => { await held; await route.fulfill({ json: { summary: 'About the merge' } }) })
  await openProjectHistory(page)
  await page.getByRole('button', { name: /Merge side/ }).click()
  await page.getByRole('button', { name: 'AI summary' }).click()
  await expect(page.getByText('Summarising this commit…')).toBeVisible()
  await page.getByRole('button', { name: /Start/ }).click()
  const response = page.waitForResponse('**/api/commit-summary')
  release()
  await response
  await expect(page.getByRole('button', { name: 'AI summary' })).toBeVisible()
  await expect(page.getByText('About the merge')).toHaveCount(0)
  await page.getByRole('button', { name: /Merge side/ }).click()
  await expect(page.getByText('About the merge')).toBeVisible()
})

test('says when there are no commits, or the history cannot be read', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/history', (route) => route.fulfill({ json: { commits: [], truncated: false } }))
  await openProjectHistory(page)
  await expect(page.getByText('There are no commits yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Close history view' }).click()

  await page.unroute('**/api/history')
  await page.route('**/api/history', (route) => route.fulfill({ status: 500, json: { error: 'no network' } }))
  await openProjectHistory(page)
  await expect(page.getByRole('alert')).toContainText('no network')
})

test('Git history… on a task shows its own checkout; files, other tasks and search replace it', async ({ page }) => {
  await addProject(page)
  await clickNewTask(page)
  await chooseFreeText(page)
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Git history…' }).click()
  const list = page.getByRole('list', { name: 'Task history' })
  await expect(list.getByRole('button', { name: /init/ })).toBeVisible({ timeout: 30000 })
  await expect(list.locator('.ref.current')).toBeVisible()
  await list.getByRole('button', { name: /init/ }).click()
  await expect(page.getByTestId('commit-detail')).toContainText('README.md')

  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Files…' }).click()
  await expect(page.getByRole('tree', { name: 'Task files' })).toBeVisible()
  await expect(list).toBeHidden()

  await openProjectHistory(page)
  await expect(page.getByRole('list', { name: 'Project history' })).toBeVisible()
  await expect(page.getByRole('tree')).toHaveCount(0)
  await clickNewTask(page)
  await expect(page.getByRole('list', { name: 'Project history' })).toBeHidden()

  await openProjectHistory(page)
  await page.getByTestId('project-search-button').click()
  await expect(page.getByRole('list', { name: 'Project history' })).toBeHidden()
})
