import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { WEB2_URL, WEB_URL } from './env'
import { addProject, API, freshApp, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))
// The backend outlives each test, so stop whatever dev servers a test left running.
test.afterEach(async ({ request }) => stopAll(request))

async function stopAll(request: APIRequestContext) {
  const text = await (await request.get('/api/state', { headers: API })).text().catch(() => '')
  const ids: string[] = []
  try { for (const p of JSON.parse(text).projects) for (const t of p.tasks) ids.push(t.id) } catch { /* nothing saved */ }
  for (const taskId of ids) await request.post('/api/devserver/stop', { headers: API, data: { taskId } })
}

/** Adds a task to the named project and chooses "Free text prompt". */
async function newTaskIn(page: Page, projectName: string) {
  const row = page.locator('.project-row').filter({ has: page.locator('.project', { hasText: new RegExp(`${projectName}\\s*$`) }) })
  await row.getByRole('button', { name: 'New task' }).click({ force: true })
  await page.getByRole('button', { name: /Free text prompt/ }).click()
  await expect(page.locator('.meta .port')).toBeVisible({ timeout: 30000 })
}
const devPort = async (page: Page) => Number((await page.locator('.meta .port').textContent())!.replace(':', ''))
const status = (page: Page) => page.getByTestId('dev-status')
const ask = (page: Page) => page.locator('.dev-ask')
const answer = async (page: Page, command: string) => {
  await ask(page).getByLabel('Dev server command').fill(command)
  await ask(page).getByRole('button', { name: 'Start dev server' }).click()
}
/** The (single) text a dev server on `port` answers with. */
const body = async (request: APIRequestContext, port: number) => (await request.get(`http://127.0.0.1:${port}/`)).text()

test('a new web-app task asks once how to start the dev server, suggesting the project’s own scripts', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await expect(ask(page)).toContainText("How do you start webapp's dev server?")
  await expect(ask(page).getByLabel('Dev server command')).toHaveValue('npm run serve:app')
  await expect(status(page)).toHaveText('not running')
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0) // the question comes first
})

test('the answer starts the dev server on the task’s own port, and is shown as running', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await answer(page, 'node serve.mjs')

  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
  await page.locator('.dev-log summary').click()
  await expect(page.locator('.dev-log pre')).toContainText(`listening on ${port}`)
})

test('later tasks in the same project start by themselves with the remembered command, each on its own port', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const first = await devPort(page)
  await answer(page, 'node serve.mjs')
  await expect(status(page)).toHaveText('running')

  await newTaskIn(page, 'webapp')
  const second = await devPort(page)
  expect(second).not.toBe(first)
  await expect(ask(page)).toHaveCount(0)      // not asked again
  await expect(status(page)).toHaveText('running')
  expect(await body(request, second)).toBe(`dev server on ${second}`)
  expect(await body(request, first)).toBe(`dev server on ${first}`) // the first one is still up
})

test('a different project is asked for its own command', async ({ page }) => {
  await addProject(page, WEB_URL)
  await addProject(page, WEB2_URL)
  await newTaskIn(page, 'webapp')
  await answer(page, 'node serve.mjs')
  await newTaskIn(page, 'webapp-two')
  await expect(ask(page)).toContainText("How do you start webapp-two's dev server?")
})

test('Stop shuts the server down and Start brings it back', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await answer(page, 'node serve.mjs')
  await expect(status(page)).toHaveText('running')

  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(status(page)).toHaveText('stopped')
  await expect(request.get(`http://127.0.0.1:${port}/`)).rejects.toThrow()

  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
})

test('a command that fails is reported with its output, and can be corrected from Edit project', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await answer(page, `node -e "console.error('boom'); process.exit(3)"`)
  await expect(status(page)).toHaveText('failed (exit 3)')
  await page.locator('.dev-log summary').click()
  await expect(page.locator('.dev-log pre')).toContainText('boom')

  await page.locator('.project', { hasText: 'webapp' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit project…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Dev server command')).toHaveValue(/process\.exit\(3\)/)
  await dialog.getByLabel('Dev server command').fill('node serve.mjs')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
})

test('"Don’t start one" is remembered: no server now, no questions for later tasks, and Start still works on request', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await ask(page).getByRole('button', { name: "Don't start one" }).click()
  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveText('not running')

  await newTaskIn(page, 'webapp')
  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveText('not running')

  const port = await devPort(page)
  await page.getByRole('button', { name: 'Start', exact: true }).click() // asks again, on request
  await answer(page, 'node serve.mjs')
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
})

test('the command can be given up front in the new-project dialog, so the first task starts straight away', async ({ page, request }) => {
  await page.getByRole('button', { name: '+ New project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(WEB_URL)
  await dialog.getByLabel('Dev server command').fill('node serve.mjs')
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
})

test('the server keeps running, and is shown as running, after the page is reloaded', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await answer(page, 'node serve.mjs')
  await expect(status(page)).toHaveText('running')
  await page.waitForTimeout(700) // let the state save
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(status(page)).toHaveText('running')
  expect(await body(request, port)).toBe(`dev server on ${port}`)
})

test('archiving a task stops its dev server', async ({ page, request }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  const port = await devPort(page)
  await answer(page, 'node serve.mjs')
  await expect(status(page)).toHaveText('running')

  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(async () => { await expect(request.get(`http://127.0.0.1:${port}/`)).rejects.toThrow() }).toPass({ timeout: 10000 })
})

test('a project that is not a web app is never asked and gets no dev-server controls', async ({ page }) => {
  await addProject(page)
  await page.locator('.project-row').first().getByRole('button', { name: 'New task' }).click({ force: true })
  await page.getByRole('button', { name: /Free text prompt/ }).click()
  await expect(page.locator('.meta code').first()).toBeVisible({ timeout: 30000 })
  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveCount(0)
})
