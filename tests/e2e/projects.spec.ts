import { expect, test } from '@playwright/test'
import { addProject, API, freshApp, mockClone, openProjectSettings, project, taskRow } from './helpers'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DATA_DIR, FIXTURES, FIXTURE_REPO, FIXTURE_URL, WEB_REPO, fileUrl } from './env'

const WEB_URL = fileUrl(WEB_REPO)

test.beforeEach(async ({ page, request }) => freshApp(page, request))

test('starts empty, with an empty URL field in the new-project dialog', async ({ page }) => {
  await expect(page.getByText('To get started, add a new project')).toBeVisible()
  await expect(page.getByTestId('disclaimer')).toHaveText(/^Warning: .*consider sandboxing them/)
  await expect(page.getByRole('link', { name: 'Sandboxing advice' })).toHaveAttribute('href', 'https://code.claude.com/docs/en/sandbox-environments')
  await page.getByRole('button', { name: '+ Add project' }).click()
  await expect(page.getByLabel('Origin repository URL')).toHaveValue('')
})

test('validates URLs, then clones and adds a project named after the repository', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  const clone = dialog.getByRole('button', { name: 'Clone >' })

  await dialog.getByLabel('Origin repository URL').fill('not a url')
  await expect(dialog.getByText('Enter a Git URL')).toBeVisible()
  await expect(clone).toBeDisabled()

  await dialog.getByLabel('Origin repository URL').fill(FIXTURE_URL)
  await dialog.getByLabel('Upstream repository URL').fill('nonsense')
  await expect(clone).toBeDisabled()
  await dialog.getByLabel('Upstream repository URL').fill('')
  await expect(clone).toBeEnabled()
  await clone.click()

  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog.getByTestId('detected')).toHaveText('No web project detected.')
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(project(page, 'origin')).toBeVisible()
})

test('a failed clone stays on the first step with the error', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill('file:///definitely/not/a/repo')
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 30000 })
  await expect(dialog.getByLabel('Origin repository URL')).toBeVisible()
})

test('step two offers contribute options with editable presets; step three detects a web project and guesses its command', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(WEB_URL)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible({ timeout: 30000 })
  await expect(dialog.getByTestId('detected')).toHaveCount(0)
  await expect(dialog.getByLabel('Dev server command')).toHaveCount(0)

  const push = dialog.getByRole('radio').nth(0)
  await expect(push).toBeChecked()
  await expect(dialog.getByText('Commit and push to origin main, rebasing if necessary')).toBeVisible()
  await expect(dialog.getByText('Commit to an appropriately-named new branch on origin and open a PR to upstream')).toBeVisible()

  await dialog.getByRole('button', { name: 'Edit' }).click()
  // Edit switches to Other, pre-filled with the preset, which itself is left alone
  await expect(dialog.getByRole('radio').nth(2)).toBeChecked()
  await expect(dialog.getByLabel('Other contribute command')).toHaveValue('Commit and push to origin main, rebasing if necessary')
  await expect(dialog.getByText('Commit and push to origin main, rebasing if necessary')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await dialog.getByLabel('Other contribute command').fill('Open a merge request')
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog.getByTestId('detected')).toContainText('Detected a web project')
  await expect(dialog.getByLabel('Dev server command')).toHaveValue('npm run serve:app')
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(project(page, 'webapp')).toBeVisible()

  // The contribute command is saved as the project's Upload prompt, shown in its settings.
  const settings = await openProjectSettings(page)
  await settings.getByRole('tab', { name: 'Prompts' }).click()
  await expect(settings.getByLabel('Contribute button prompt for this project')).toHaveValue('Open a merge request')
})

const PLANETS = path.join(DATA_DIR, 'checkouts', '_planets')
const planetsFor = (name: string) => (fs.existsSync(PLANETS) ? fs.readdirSync(PLANETS).filter((d) => d.startsWith(`${name}-`)) : [])

test('step two pre-selects pull requests, "pull request created" and the develop branch from the repository\'s history', async ({ page }) => {
  // Its own repository (the tests run in parallel): squash-merged pull requests, no CI, and a develop branch ahead of main.
  const repo = path.join(FIXTURES, 'wizard-suggest')
  fs.rmSync(repo, { recursive: true, force: true })
  fs.mkdirSync(repo, { recursive: true })
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  for (let i = 1; i <= 6; i++) { fs.writeFileSync(path.join(repo, `f${i}`), String(i)); git('add', '-A'); git('commit', '-qm', `Change ${i} (#${i})`) }
  git('checkout', '-q', '-b', 'develop'); fs.writeFileSync(path.join(repo, 'dev'), 'd'); git('add', '-A'); git('commit', '-qm', 'On develop (#7)')
  git('checkout', '-q', 'main')
  for (const d of planetsFor('wizard-suggest')) fs.rmSync(path.join(PLANETS, d), { recursive: true, force: true })

  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(fileUrl(repo))
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByTestId('suggested')).toContainText('6 of the last 6 commits on main came from pull requests', { timeout: 30000 })
  await expect(dialog.getByRole('radio', { name: /open a PR to upstream/ })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'A pull request has been created' })).toBeChecked()
  await expect(dialog.getByRole('textbox', { name: /^Target branch/ })).toHaveValue('origin/develop')

  // Going back and forth keeps what the user changed.
  await dialog.getByRole('radio', { name: 'CI has passed' }).check()
  await dialog.getByRole('textbox', { name: /^Target branch/ }).fill('bad branch')
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeDisabled()
  await dialog.getByRole('textbox', { name: /^Target branch/ }).fill('origin/main')
  await dialog.getByRole('button', { name: '< Back' }).click()
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('radio', { name: 'CI has passed' })).toBeChecked()
  await expect(dialog.getByRole('textbox', { name: /^Target branch/ })).toHaveValue('origin/main')

  await dialog.getByRole('button', { name: 'Next >' }).click()
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(project(page, 'wizard-suggest')).toBeVisible()
  const settings = await openProjectSettings(page)
  await expect(settings.getByRole('textbox', { name: 'Target branch for diff calculation' })).toHaveValue('origin/main')
})

test('step two fills the target branch with origin/main, or upstream/main once an upstream is registered, and will not take it blank', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(FIXTURE_URL)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  const target = dialog.getByRole('textbox', { name: /^Target branch/ })
  await expect(target).toHaveValue('origin/main', { timeout: 30000 })
  await expect(target).toHaveAttribute('placeholder', 'origin/main')
  await expect(dialog.getByText(/leave blank/i)).toHaveCount(0)
  await expect(dialog.getByText('Optional')).toHaveCount(0)

  await dialog.getByRole('button', { name: '< Back' }).click()
  await dialog.getByLabel('Upstream repository URL').fill('https://github.com/up/stream.git')
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(target).toHaveValue('upstream/main')
  await expect(target).toHaveAttribute('placeholder', 'upstream/main')

  // Nothing is not an answer here.  (Typing marks the step as the user's own, so this comes last.)
  await target.fill('')
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeDisabled()
})

test('cancelling on the second step removes the shared clone made by the first', async ({ page }) => {
  // Its own repository, so no other test (they run in parallel) shares this planet.
  const repo = path.join(FIXTURES, 'wizard-cancel')
  fs.rmSync(repo, { recursive: true, force: true })
  execFileSync('git', ['clone', '-q', WEB_REPO, repo])
  for (const d of planetsFor('wizard-cancel')) fs.rmSync(path.join(PLANETS, d), { recursive: true, force: true })
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(fileUrl(repo))
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible({ timeout: 30000 })
  expect(planetsFor('wizard-cancel')).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => planetsFor('wizard-cancel')).toHaveLength(0)
  await expect(page.locator('.project')).toHaveCount(0)
})

test('rejects adding the same project twice', async ({ page }) => {
  await addProject(page)
  await page.getByRole('button', { name: '+ Add project' }).click()
  await page.getByLabel('Origin repository URL').fill(FIXTURE_URL)
  await expect(page.getByText('already been added')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Clone >' })).toBeDisabled()
})

test('escape closes the dialog without adding anything', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.locator('.project')).toHaveCount(0)
})

test('the project menu no longer has Edit project; its fields are in Project settings', async ({ page }) => {
  await addProject(page)
  await project(page, 'origin').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Project settings…' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Edit project…' })).toHaveCount(0)
})

test('the upstream is edited under Git remotes, saved when valid, and can be cleared', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Git remotes' }).click()
  await expect(dialog.getByLabel('Origin repository URL')).toHaveValue(FIXTURE_URL)
  const upstream = dialog.getByLabel('Upstream repository URL')
  await expect(upstream).toHaveValue('')

  await upstream.fill('nonsense')
  await upstream.blur()
  await expect(dialog.getByText('Enter a Git URL, or leave blank')).toBeVisible()

  await upstream.fill('https://github.com/up/stream.git')
  await upstream.blur()
  await expect(dialog.getByText('Enter a Git URL, or leave blank')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const again = await openProjectSettings(page)
  await again.getByRole('tab', { name: 'Git remotes' }).click()
  await expect(again.getByLabel('Upstream repository URL')).toHaveValue('https://github.com/up/stream.git')

  await again.getByLabel('Upstream repository URL').fill('')
  await again.getByLabel('Upstream repository URL').blur()
  await page.keyboard.press('Escape')
  const cleared = await openProjectSettings(page)
  await cleared.getByRole('tab', { name: 'Git remotes' }).click()
  await expect(cleared.getByLabel('Upstream repository URL')).toHaveValue('')
})

test('the origin can be changed to another copy of the same history, updating the project\'s checkouts', async ({ page }) => {
  // A second repository with the same history as the fixture (a fork or move of it).
  const copy = path.join(FIXTURES, 'origin-copy')
  fs.rmSync(copy, { recursive: true, force: true })
  execFileSync('git', ['clone', '-q', FIXTURE_REPO, copy])
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Git remotes' }).click()
  const origin = dialog.getByLabel('Origin repository URL')
  const change = dialog.getByRole('button', { name: 'Change origin' })
  await expect(change).toBeDisabled() // nothing to change yet

  await origin.fill('not a url')
  await expect(dialog.getByText('Enter a Git URL, e.g.')).toBeVisible()
  await expect(change).toBeDisabled()

  await origin.fill(fileUrl(copy))
  await change.click()
  await expect(dialog.getByTestId('origin-message')).toContainText('Origin changed', { timeout: 30000 })
  await page.keyboard.press('Escape')
  const again = await openProjectSettings(page)
  await again.getByRole('tab', { name: 'Git remotes' }).click()
  await expect(again.getByLabel('Origin repository URL')).toHaveValue(fileUrl(copy))
})

test('an origin with a different history is refused, and the project keeps its origin', async ({ page }) => {
  const other = path.join(FIXTURES, 'origin-unrelated')
  fs.rmSync(other, { recursive: true, force: true })
  fs.mkdirSync(other, { recursive: true })
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: other, env, stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(other, 'x'), 'something else entirely'); git('add', '-A'); git('commit', '-qm', 'A different project')
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Git remotes' }).click()
  await dialog.getByLabel('Origin repository URL').fill(fileUrl(other))
  await dialog.getByRole('button', { name: 'Change origin' }).click()
  await expect(dialog.getByRole('alert')).toContainText('different history', { timeout: 30000 })
  await expect(dialog.getByLabel('Origin repository URL')).toHaveValue(FIXTURE_URL) // put back
})

test('an origin that cannot be fetched is reported and the project keeps its origin', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Git remotes' }).click()
  await dialog.getByLabel('Origin repository URL').fill('file:///nonexistent/repo')
  await dialog.getByRole('button', { name: 'Change origin' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Could not use that repository', { timeout: 30000 })
  await page.keyboard.press('Escape')
  const again = await openProjectSettings(page)
  await again.getByRole('tab', { name: 'Git remotes' }).click()
  await expect(again.getByLabel('Origin repository URL')).toHaveValue(FIXTURE_URL)
})

test('another project\'s origin cannot be used', async ({ page }) => {
  await addProject(page)
  await addProject(page, WEB_URL)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Git remotes' }).click()
  const current = await dialog.getByLabel('Origin repository URL').inputValue()
  await dialog.getByLabel('Origin repository URL').fill(current === FIXTURE_URL ? WEB_URL : FIXTURE_URL)
  await expect(dialog.getByText('already been added')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Change origin' })).toBeDisabled()
})

test('removing a project needs two confirmations, each focusing Cancel, with the buttons swapped in the second', async ({ page }) => {
  await addProject(page)
  await project(page, 'origin').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove project…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('all open and archived tasks')).toBeVisible()
  await expect(dialog.getByText('per-project configuration')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  // Cancelling keeps the project
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(project(page, 'origin')).toBeVisible()

  await project(page, 'origin').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove project…' }).click()
  await dialog.getByRole('button', { name: 'Remove…' }).click()
  await expect(dialog.getByRole('heading', { name: 'Are you absolutely sure?' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  const [first, second] = await dialog.getByRole('button').all()
  await expect(first).toHaveText('Yes, remove it')
  await expect(second).toHaveText('Cancel')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(project(page, 'origin')).toBeVisible()

  await project(page, 'origin').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove project…' }).click()
  await dialog.getByRole('button', { name: 'Remove…' }).click()
  await dialog.getByRole('button', { name: 'Yes, remove it' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.project')).toHaveCount(0)
  await expect(page.getByText('To get started, add a new project')).toBeVisible()
})

test('shows open issues (from upstream) and CI queue (from origin) under a GitHub project', async ({ page }) => {
  const requests: any[] = []
  await page.route('**/api/repo-stats', async (route) => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ json: { issues: 12, ciQueued: 2, ciRunning: 1, errors: {}, issuesRepo: 'up/stream', ciRepo: 'me/fork' } })
  })
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')

  await expect(page.getByText('12 open issues')).toBeVisible()
  await expect(page.locator('.status')).toContainText('CI: 1+2 running/CI: 1+2 running') // origin's, then upstream's
  expect(requests).toContainEqual({ issuesUrl: 'https://github.com/up/stream.git', ciUrl: 'https://github.com/me/fork.git' })
  expect(requests).toContainEqual({ ciUrl: 'https://github.com/up/stream.git' })
})

test('folding a project in hides its issues and CI status line, its tasks and its Archived section', async ({ page, request }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 12, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'me/fork', ciRepo: 'me/fork' } }))
  // Seeded, as a task can't be archived with a mocked clone.
  const task = (id: string, name: string, archived: boolean) => ({ id, name, status: 'idle', sessionId: id, sessionStarted: false, messages: [], draft: '', archived })
  const res = await request.put('/api/state', { headers: API, data: JSON.stringify({ version: 1, projects: [
    { id: 'p1', name: 'fork', gitUrl: 'https://github.com/me/fork.git', tasks: [task('t1', 'Task 1', false), task('t2', 'Task 2', true)] },
  ] }) })
  expect(res.ok()).toBe(true)
  await page.reload()

  const status = page.locator('div.status')
  const archived = page.locator('.archived-head')
  await expect(status).toContainText('12 open issues')
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  await expect(archived).toContainText('Archived (1)')

  await project(page, 'fork').click()
  await expect(status).toHaveCount(0)
  await expect(taskRow(page, 'Task 1')).toBeHidden()
  await expect(archived).toBeHidden()

  await project(page, 'fork').click()
  await expect(status).toContainText('12 open issues')
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  await expect(archived).toBeVisible()
})

test('shows no status line for a non-GitHub project', async ({ page }) => {
  await addProject(page)
  await expect(project(page, 'origin')).toBeVisible()
  // (Not getByText: the closed dialog's help text also mentions "open issues".)
  await expect(page.locator('.status')).toHaveCount(0)
})

test('the divider resizes the panes', async ({ page }) => {
  const left = page.locator('.pane').first()
  const before = (await left.boundingBox())!.width
  const divider = page.getByRole('separator')
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + 200, { steps: 5 })
  await page.mouse.up()
  expect((await left.boundingBox())!.width).toBeGreaterThan(before + 100)
})

test('a stuck CI run is not counted as queued, but is mentioned in the tooltip', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: {
      issues: 0, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'me/fork', ciRepo: 'me/fork',
      ciStale: [{ name: 'Deploy to GitHub Pages', status: 'queued', createdAt: '2026-08-06T21:25:34Z', url: 'https://github.com/me/fork/actions/runs/1' }],
    } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git')
  const status = page.locator('.status')
  await expect(status).toContainText('CI idle')
  await expect(status).not.toContainText('queued')
  await expect(status).toHaveAttribute('title', /"Deploy to GitHub Pages" has been queued since 2026-08-06 \(stuck\?\)/)
})

for (const [state, mark] of [['passed', '✓'], ['failed', '✗']] as const) {
  test(`a ${mark} before the CI label shows whether CI ${state} on the latest commit`, async ({ page }) => {
    await page.route('**/api/repo-stats', (route) =>
      route.fulfill({ json: { issues: 0, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'me/fork', ciRepo: 'me/fork', ciLatest: { state, runs: 1 } } }))
    await mockClone(page)
    await addProject(page, 'https://github.com/me/fork.git')
    await expect(page.locator('.status .verdict')).toHaveText(mark)
    await expect(page.locator('.status')).toContainText(`${mark}CI idle`)
  })
}

test('no ✓ or ✗ is shown while any CI is running', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 0, ciQueued: 0, ciRunning: 1, errors: {}, issuesRepo: 'me/fork', ciRepo: 'me/fork', ciLatest: { state: 'passed', runs: 1 } } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git')
  await expect(page.locator('.status')).toContainText('CI: 1 running')
  await expect(page.locator('.status .verdict')).toHaveCount(0)
})

test('the CI status links to the repository’s GitHub Actions page in a new tab', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 3, ciQueued: 0, ciRunning: 1, errors: {}, issuesRepo: 'up/stream', ciRepo: 'me/fork', forge: 'GitHub', ciLink: 'https://github.com/me/fork/actions' } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git')
  const link = page.locator('.status a', { hasText: 'CI: 1 running' })
  await expect(link).toHaveAttribute('href', 'https://github.com/me/fork/actions')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noopener/)
  await expect(page.locator('.status a')).toHaveCount(1) // the issue count is plain text
})

test('with an upstream, CI is shown twice: origin’s then upstream’s after a slash, each linking to its own repo', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => {
    const req = route.request().postDataJSON() as { issuesUrl?: string; ciUrl?: string }
    return route.fulfill({ json: req.issuesUrl
      ? { issues: 3, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'up/stream', ciRepo: 'me/fork', forge: 'GitHub', ciLink: 'https://github.com/me/fork/actions', ciLatest: { state: 'passed', runs: 1 } }
      : { ciQueued: 2, ciRunning: 1, errors: {}, ciRepo: 'up/stream', forge: 'GitHub', ciLink: 'https://github.com/up/stream/actions', ciLatest: { state: 'passed', runs: 1 } } })
  })
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  const status = page.locator('.status')
  await expect(status).toContainText('✓CI idle/CI: 1+2 running')
  await expect(status.locator('a', { hasText: 'CI idle' })).toHaveAttribute('href', 'https://github.com/me/fork/actions')
  await expect(status.locator('a', { hasText: '1+2 running' })).toHaveAttribute('href', 'https://github.com/up/stream/actions')
})

test('when both origin and upstream CI are idle, each shows its own ✓ or ✗', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => {
    const req = route.request().postDataJSON() as { issuesUrl?: string; ciUrl?: string }
    return route.fulfill({ json: req.issuesUrl
      ? { issues: 3, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'up/stream', ciRepo: 'me/fork', forge: 'GitHub', ciLink: 'https://github.com/me/fork/actions', ciLatest: { state: 'passed', runs: 1 } }
      : { ciQueued: 0, ciRunning: 0, errors: {}, ciRepo: 'up/stream', forge: 'GitHub', ciLink: 'https://github.com/up/stream/actions', ciLatest: { state: 'failed', runs: 1 } } })
  })
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git', 'https://github.com/up/stream.git')
  const status = page.locator('.status')
  await expect(status).toContainText('✓CI idle/✗CI idle')
  await expect(status.locator('.verdict')).toHaveText(['✓', '✗'])
})

test('a GitLab project shows its figures and links CI to the pipelines page', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 5, ciQueued: 0, ciRunning: 2, errors: {}, issuesRepo: 'grp/sub/proj', ciRepo: 'grp/sub/proj', forge: 'GitLab', ciLink: 'https://git.example.org/grp/sub/proj/-/pipelines' } }))
  await mockClone(page)
  await addProject(page, 'https://git.example.org/grp/sub/proj.git')
  await expect(page.getByText('5 open issues')).toBeVisible()
  const link = page.locator('.status a', { hasText: 'CI: 2 running' })
  await expect(link).toHaveAttribute('href', 'https://git.example.org/grp/sub/proj/-/pipelines')
  await expect(page.locator('.status')).toHaveAttribute('title', /Issues: grp\/sub\/proj \(GitLab\)/)
})

test('a remote on a host that is neither GitHub nor GitLab shows no status line', async ({ page }) => {
  const asked = { n: 0 }
  await page.route('**/api/repo-stats', (route) => { asked.n++; return route.fulfill({ json: { errors: {}, unsupported: true } }) })
  await mockClone(page)
  await addProject(page, 'https://code.example.org/me/thing.git')
  await expect.poll(() => asked.n).toBe(2) // the wizard's access check (the host could be a GitLab), then the status line's own
  await expect(project(page, 'thing')).toBeVisible()
  await expect(page.locator('.status')).toHaveCount(0)
})

test('without a CI repository the CI text is not a link', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 3, ciQueued: 0, ciRunning: 0, errors: {}, issuesRepo: 'up/stream' } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git')
  await expect(page.locator('.status')).toContainText('3 open issues')
  await expect(page.locator('.status a')).toHaveCount(0)
})

test('hovering the CI status lists what is running and queued, with branches', async ({ page }) => {
  const ciLive = [
    { name: 'Lint', status: 'queued', branch: 'dev' },
    { name: 'Tests', status: 'in_progress', branch: 'main' },
    { name: 'Build', status: 'in_progress', branch: 'main' },
  ]
  await page.route('**/api/repo-stats', (route) =>
    route.fulfill({ json: { issues: 3, ciQueued: 1, ciRunning: 2, ciLive, errors: {}, issuesRepo: 'me/fork', ciRepo: 'me/fork', ciLink: 'https://github.com/me/fork/actions' } }))
  await mockClone(page)
  await addProject(page, 'https://github.com/me/fork.git')
  await expect(page.locator('.status a', { hasText: 'CI: 2+1 running' })).toHaveAttribute('title', 'Running: Tests, Build @ main\nQueued: Lint @ dev\nhttps://github.com/me/fork/actions')
  await expect(page.locator('.status')).toHaveAttribute('title', /Issues: me\/fork/) // the rest of the line keeps its own
})

test('a GitHub project has a link, left of search, to its origin repository page', async ({ page }) => {
  await page.route('**/api/repo-stats', (route) => route.fulfill({ json: { errors: {} } }))
  await mockClone(page)
  await addProject(page, 'git@github.com:me/fork.git', 'https://github.com/up/stream.git')
  const link = page.getByRole('link', { name: 'Open fork on GitHub' })
  await expect(link).toHaveAttribute('href', 'https://github.com/me/fork') // origin, not upstream
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noopener/)
  const left = (await link.boundingBox())!
  const search = (await page.getByTestId('project-search-button').boundingBox())!
  expect(left.x + left.width).toBeLessThanOrEqual(search.x)
  expect(Math.abs(left.y - search.y)).toBeLessThan(1)
})

test('a project whose origin is not on GitHub has no repository page link', async ({ page }) => {
  await addProject(page, FIXTURE_URL)
  await expect(project(page, 'origin')).toBeVisible()
  await expect(page.getByTestId('project-web-link')).toHaveCount(0)
})
