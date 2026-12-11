import { expect, test, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { BROKEN_URL, WEB2_URL, WEB_URL } from './env'
import { addProject, ask, freshApp, prompt, taskRow, chooseFreeText, clickNewTaskOn } from './helpers'

const PORT_RANGE = [5400, 5999]
const inRange = (p: number) => p >= PORT_RANGE[0] && p <= PORT_RANGE[1]

test.beforeEach(async ({ page, request }) => freshApp(page, request))

/** Adds a task to the named project and chooses "Free text prompt". */
async function newTaskIn(page: Page, projectName: string) {
  // (Matched at the end of the heading, so "webapp" does not also match "webapp-two".)
  const row = page.locator('.project-row').filter({ has: page.locator('.project', { hasText: new RegExp(`${projectName}\\s*$`) }) })
  await clickNewTaskOn(row)
  await chooseFreeText(page)
}
/** The checkout's path, once its install is over (the task is usable earlier, while node_modules is still being made). */
const checkoutPath = async (page: Page) => {
  const path = (await page.getByTestId('copy-path').getAttribute('title', { timeout: 30000 }))!.trim()
  await expect(page.getByTestId('installing')).toHaveCount(0, { timeout: 60000 })
  return path
}
const devPort = async (page: Page) => Number((await page.locator('.meta .port').textContent({ timeout: 30000 }))!.replace(':', ''))
const sh = (cwd: string, cmd: string) => execSync(cmd, { cwd, encoding: 'utf8' }).trim()

test('a web app’s dependencies are installed and its checkout is left clean for git', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const co = await checkoutPath(page)

  expect(fs.existsSync(path.join(co, 'node_modules', 'local-dep', 'package.json'))).toBe(true)
  expect(sh(co, 'git status --porcelain')).toBe('')      // node_modules is not in the project's .gitignore, yet nothing shows
  expect(sh(co, 'git diff')).toBe('')                    // package.json and the lockfile are untouched
  expect(fs.readFileSync(path.join(co, '.git/info/exclude'), 'utf8')).toContain('/node_modules')
  expect(fs.existsSync(path.join(co, '.env.local'))).toBe(false) // no config files were written to carry the port
  await expect(page.locator('.setup-warning')).toHaveCount(0)
})

test('a web app task shows its own dev-server port', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  expect(inRange(port)).toBe(true)
  await expect(page.locator('.meta .port')).toHaveAttribute('title', /unique across all projects and tasks/)
})

test('a project that is not a Node project gets no install and no port', async ({ page }) => {
  await addProject(page) // the plain README fixture
  await newTaskIn(page, 'origin')
  await checkoutPath(page)
  await expect(page.locator('.meta .port')).toHaveCount(0)
  await expect(page.locator('.setup-warning')).toHaveCount(0)
})

test('every task gets a different port, across tasks and across projects', async ({ page }) => {
  await addProject(page, WEB_URL)
  await addProject(page, WEB2_URL)
  const ports: number[] = []
  for (const name of ['webapp', 'webapp-two', 'webapp']) {
    await newTaskIn(page, name)
    ports.push(await devPort(page))
  }
  expect(new Set(ports).size).toBe(3)
  expect(ports.every(inRange)).toBe(true)
})

test('ports are kept across a reload and a finished task’s port is not handed out again', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const first = await devPort(page)
  await page.waitForTimeout(700)
  await page.reload()
  await taskRow(page, 'Task 1').click()
  expect(await devPort(page)).toBe(first)

  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await newTaskIn(page, 'webapp')
  expect(await devPort(page)).not.toBe(first)
})

test('the agent is given the task’s port, loads the port guard and is told how dev servers are moved', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await ask(page, 'which port should I use')
  await expect(page.getByText(`PORT=${port} TUSKA_PORT=${port} guard=loaded note=own dev-server port: ${port}`)).toBeVisible()
})

test('a project with no port gets no port variables and no guard', async ({ page }) => {
  await addProject(page)
  await newTaskIn(page, 'origin')
  await checkoutPath(page)
  await ask(page, 'which port should I use')
  await expect(page.getByText('PORT=unset TUSKA_PORT=unset guard=absent note=absent')).toBeVisible()
})

/** Holds the install (the setup request) open until the returned function is called, so the app can be used meanwhile. */
async function slowInstall(page: Page) {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/api/setup', async (route) => { const response = await route.fetch(); await gate; await route.fulfill({ response }) })
  return release
}
const send = (p: Page) => p.getByRole('button', { name: 'Enter', exact: true })
const NOTE = 'Note from the app'

test('while dependencies install, the task says so but can already be used, and the agent is told', async ({ page }) => {
  const release = await slowInstall(page)
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')

  await expect(page.getByTestId('installing')).toContainText('installing dependencies')
  await expect(page.getByTestId('install-hint')).toContainText('still installing')
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/idle/)
  await prompt(page).fill('work while it installs')
  await expect(send(page)).toBeEnabled()
  await prompt(page).press('Enter')
  await expect(page.getByText(/You said:.*work while it installs/)).toBeVisible() // (the install note makes the echo span paragraphs)
  await expect(page.getByText(NOTE).first()).toBeVisible() // what the agent received, shown by the stand-in agent's echo

  release()
  await expect(page.locator('.meta .port')).toBeVisible()
  await expect(page.getByTestId('installing')).toHaveCount(0)
  await expect(page.getByTestId('install-hint')).toHaveCount(0)
  await prompt(page).fill('one more') // the box was emptied by the send above
  await expect(send(page)).toBeEnabled()
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done|idle/)
})

test('once the install has finished, messages no longer carry the install note', async ({ page }) => {
  const release = await slowInstall(page)
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await expect(page.getByTestId('install-hint')).toBeVisible()
  release()
  await expect(page.locator('.meta .port')).toBeVisible()
  await ask(page, 'after the install')
  await expect(page.getByText(NOTE)).toHaveCount(0)
})

test('an install that takes a long time keeps showing its output and does not freeze the app', async ({ page }) => {
  const release = await slowInstall(page)
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const log = page.getByTestId('install-hint').locator('pre.log')
  await expect(log).toContainText(/Installing dependencies|npm ci/, { timeout: 30000 }) // progress arrives while the request is still open
  // Still responsive: the draft can be edited, and another tab of the UI (the task list) can be used.
  await prompt(page).fill('typing while waiting')
  await expect(prompt(page)).toHaveValue('typing while waiting')
  await page.waitForTimeout(3000) // a few seconds of waiting changes nothing
  await expect(page.getByTestId('install-hint')).toBeVisible()
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  release()
  await expect(page.getByTestId('install-hint')).toHaveCount(0)
})

test('archiving a blank task while it installs removes it cleanly, and the install ending afterwards changes nothing', async ({ page }) => {
  const release = await slowInstall(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await expect(page.getByTestId('install-hint')).toBeVisible()
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(page.locator('.task')).toHaveCount(0)
  release()
  await page.waitForTimeout(1500)
  await expect(page.locator('.task')).toHaveCount(0)
  await expect(page.getByTestId('dev-status')).toHaveCount(0) // no dev server was started for it
  expect(errors).toEqual([])
})

test('a failed install is reported with its output, and the task still works', async ({ page }) => {
  await addProject(page, BROKEN_URL)
  await newTaskIn(page, 'broken-install')
  await checkoutPath(page)

  const warning = page.locator('.setup-warning')
  await expect(warning).toContainText('Installing dependencies failed')
  await expect(warning).toContainText('npm ci failed')
  await expect(warning).toContainText('the agent can retry the install')
  await expect(page.locator('.meta .port')).toBeVisible() // it is still a web app with its own port
  expect(sh(await checkoutPath(page), 'git status --porcelain')).toBe('')

  await ask(page, 'carry on regardless')                    // and the agent can be used
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
})

test('the dev-server port is a link that opens that server in a new tab', async ({ page, context }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  const link = page.locator('.meta a.port')
  await expect(link).toHaveAttribute('href', `http://localhost:${port}/`)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', /noopener/)
  await expect(link).toHaveAttribute('title', /Open http:\/\/localhost:\d+\/ in a new tab/)

  // Clicking opens a new tab at that URL (answered by a stub: nothing really listens there) and leaves this one alone.
  await context.route(`http://localhost:${port}/**`, (route) => route.fulfill({ contentType: 'text/html', body: 'stub dev server' }))
  const opened = context.waitForEvent('page')
  await link.click()
  const tab = await opened
  await expect(tab.getByText('stub dev server')).toBeVisible()
  expect(tab.url()).toBe(`http://localhost:${port}/`)
  await expect(page.locator('.meta .port')).toBeVisible()
})
