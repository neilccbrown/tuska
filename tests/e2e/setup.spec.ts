import { expect, test, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { BROKEN_URL, WEB2_URL, WEB_URL } from './env'
import { addProject, ask, freshApp, prompt, taskRow, chooseFreeText } from './helpers'

const PORT_RANGE = [5400, 5999]
const inRange = (p: number) => p >= PORT_RANGE[0] && p <= PORT_RANGE[1]

test.beforeEach(async ({ page, request }) => freshApp(page, request))

/** Adds a task to the named project and chooses "Free text prompt". */
async function newTaskIn(page: Page, projectName: string) {
  // (Matched at the end of the heading, so "webapp" does not also match "webapp-two".)
  const row = page.locator('.project-row').filter({ has: page.locator('.project', { hasText: new RegExp(`${projectName}\\s*$`) }) })
  await row.getByRole('button', { name: 'New task' }).click({ force: true })
  await chooseFreeText(page)
}
const checkoutPath = async (page: Page) => (await page.getByTestId('copy-path').getAttribute('title', { timeout: 30000 }))!.trim()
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
  await expect(page.locator('.setup-log')).toHaveCount(0)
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

test('while dependencies install, the task says so and cannot be sent yet', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/api/setup', async (route) => { const response = await route.fetch(); await gate; await route.fulfill({ response }) })
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')

  await expect(page.locator('.meta')).toContainText('installing dependencies')
  await expect(page.getByText('Installing the project\'s dependencies')).toBeVisible()
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/running/)
  await prompt(page).fill('too early')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled()

  release()
  await expect(page.locator('.meta .port')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/idle/)
})

test('a failed install is reported with its output, and the task still works', async ({ page }) => {
  await addProject(page, BROKEN_URL)
  await newTaskIn(page, 'broken-install')
  await checkoutPath(page)

  const warning = page.locator('.setup-warning')
  await expect(warning).toContainText('Installing dependencies failed')
  await expect(warning).toContainText('npm ci failed')
  await expect(warning).toContainText('the agent can retry the install')
  await page.locator('.setup-log summary').click()
  await expect(page.locator('.setup-log pre')).toContainText(/npm (error|ERR!)/i)
  await expect(page.locator('.meta .port')).toBeVisible() // it is still a web app with its own port
  expect(sh(await checkoutPath(page), 'git status --porcelain')).toBe('')

  await ask(page, 'carry on regardless')                    // and the agent can be used
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
})

test('the install output can be reviewed after a successful setup', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await checkoutPath(page)
  await expect(page.locator('.setup-log summary')).toContainText('npm ci')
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
