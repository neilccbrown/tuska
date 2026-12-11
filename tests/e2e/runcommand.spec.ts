import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { CLI_URL, FIXTURE_URL, WEB_URL } from './env'
import { addProject, API, freshApp, chooseFreeText, clickNewTaskOn } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))
// The backend outlives each test, so stop whatever a test left running.
test.afterEach(async ({ request }) => stopAll(request))

async function stopAll(request: APIRequestContext) {
  const text = await (await request.get('/api/state', { headers: API })).text().catch(() => '')
  const ids: string[] = []
  try { for (const p of JSON.parse(text).projects) for (const t of p.tasks) ids.push(t.id) } catch { /* nothing saved */ }
  for (const taskId of ids) await request.post('/api/runcommand/stop', { headers: API, data: { taskId } })
}

async function newTaskIn(page: Page, projectName: string) {
  const row = page.locator('.project-row').filter({ has: page.locator('.project', { hasText: new RegExp(`${projectName}\\s*$`) }) })
  await clickNewTaskOn(row)
  await chooseFreeText(page)
  await expect(page.getByTestId('run-button').or(page.locator('.meta .port'))).toBeVisible({ timeout: 30000 })
  await expect(page.getByTestId('installing')).toHaveCount(0, { timeout: 60000 }) // the task is usable during the install, but what it finds (the start script) comes at its end
}
const status = (page: Page) => page.getByTestId('run-status')
const ask = (page: Page) => page.getByTestId('run-ask')
const runButton = (page: Page) => page.getByTestId('run-button')
const answer = async (page: Page, command: string) => {
  await ask(page).getByLabel('Run command').fill(command)
  await ask(page).getByRole('button', { name: 'Run', exact: true }).click()
}

test('a project that is not a web app gets a Run button, and no dev server', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await expect(page.locator('.meta .port')).toHaveCount(0)
  await expect(runButton(page)).toBeVisible()
  await expect(status(page)).toHaveCount(0) // nothing has been run yet
})

test('the first Run asks how, suggesting the project’s own start script; the answer runs it and shows it finished', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await expect(ask(page)).toContainText('How do you run cli-app?')
  await expect(ask(page).getByLabel('Run command')).toHaveValue('npm start')
  await answer(page, 'npm start')

  await expect(ask(page)).toHaveCount(0)
  await expect(status(page)).toHaveText('finished')
  await expect(page.getByTestId('run-log')).toContainText('hello from cli-app')
  await expect(runButton(page)).toHaveText('Run again')
})

test('Run again runs it again, and a later task in the project runs straight away without asking', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await answer(page, "node -e \"console.log('round ' + Date.now())\"")
  await expect(status(page)).toHaveText('finished')
  const first = await page.getByTestId('run-log').textContent()
  await runButton(page).click()
  await expect(async () => expect(await page.getByTestId('run-log').textContent()).not.toBe(first)).toPass()
  await expect(status(page)).toHaveText('finished')

  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await expect(ask(page)).toHaveCount(0) // remembered
  await expect(status(page)).toHaveText('finished')
})

test('a failing command is shown as failed with its exit code and output', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await answer(page, "node -e \"console.error('boom'); process.exit(3)\"")
  await expect(status(page)).toHaveText('failed (exit 3)')
  await expect(page.getByTestId('run-log')).toContainText('boom')
})

test('output streams while it runs, and Stop ends it', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await answer(page, "node -e \"console.log('serving'); setInterval(() => {}, 1000)\"")
  await expect(status(page)).toHaveText('running')
  await expect(page.getByTestId('run-log')).toContainText('serving')
  await expect(runButton(page)).toHaveCount(0)
  await page.getByTestId('run-stop').click()
  await expect(status(page)).toHaveText('finished')
  await expect(runButton(page)).toHaveText('Run again')
})

test('cancelling the question leaves the project without a run command', async ({ page }) => {
  await addProject(page, CLI_URL)
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await ask(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(ask(page)).toHaveCount(0)
  await runButton(page).click()
  await expect(ask(page)).toBeVisible() // still asks next time
})

test('a web app has no Run button until the project has a run command', async ({ page }) => {
  await addProject(page, WEB_URL)
  await newTaskIn(page, 'webapp')
  await expect(runButton(page)).toHaveCount(0)
})

// ---- The new-project wizard ----

async function toStep2(page: Page, url: string) {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(url)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible({ timeout: 30000 })
  // Neither command is asked for on the setup step: the last step asks for whichever one suits the project.
  await expect(dialog.getByLabel('Dev server command')).toHaveCount(0)
  await expect(dialog.getByLabel('Run command')).toHaveCount(0)
  return dialog
}

test('the wizard suggests a run command for a runnable project, and the answer is used by the first Run', async ({ page }) => {
  const dialog = await toStep2(page, CLI_URL)
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog).toContainText('Step 3 of 3')
  await expect(dialog.getByRole('heading')).toHaveText('New project: run command')
  await expect(dialog.getByTestId('detected')).toHaveText('Detected a project that can be run.')
  await expect(dialog.getByLabel('Dev server command')).toHaveCount(0)
  await expect(dialog.getByLabel('Run command')).toHaveValue('npm start')
  await dialog.getByRole('button', { name: '< Back' }).click()
  await expect(dialog).toContainText('Step 2 of 3')
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(dialog).toBeHidden()

  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await expect(ask(page)).toHaveCount(0) // already given in the wizard
  await expect(status(page)).toHaveText('finished')
  await expect(page.getByTestId('run-log')).toContainText('hello from cli-app')
})

test('the wizard still has a run command page, left blank, when nothing can be guessed', async ({ page }) => {
  const dialog = await toStep2(page, FIXTURE_URL)
  await expect(dialog).toContainText('Step 2 of 3')
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog).toContainText('Step 3 of 3')
  await expect(dialog.getByTestId('detected')).toHaveText('No web project detected.')
  await expect(dialog.getByLabel('Run command')).toHaveValue('')
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(dialog).toBeHidden()
})

test('the wizard’s run command can be blanked, so the first Run asks', async ({ page }) => {
  await addProject(page, CLI_URL) // the helper clears the field
  await newTaskIn(page, 'cli-app')
  await runButton(page).click()
  await expect(ask(page)).toBeVisible()
})

test('for a web app the wizard\'s last step asks for the dev server command instead of a run command', async ({ page }) => {
  const dialog = await toStep2(page, WEB_URL)
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog).toContainText('Step 3 of 3')
  await expect(dialog.getByRole('heading')).toHaveText('New project: dev server')
  await expect(dialog.getByTestId('detected')).toContainText('Detected a web project')
  await expect(dialog.getByLabel('Dev server command')).toHaveValue('npm run serve:app')
  await expect(dialog.getByLabel('Run command')).toHaveCount(0)
})
