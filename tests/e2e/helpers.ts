import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { FAKE_ACCOUNT, FIXTURE_URL } from './env'

export const API = { 'x-tuska': '1' }

/** Wipes saved state on the backend and loads a fresh page. */
export async function freshApp(page: Page, request: APIRequestContext) {
  // The fake claude's account-wide 5-hour meter is shared by every run; start each test from a fresh one (40%, no spend).
  fs.rmSync(FAKE_ACCOUNT, { force: true })
  const res = await request.put('/api/state', { headers: API, data: JSON.stringify({ version: 1, projects: [] }) })
  expect(res.ok()).toBe(true)
  await page.goto('/')
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
}

/**
 * Waits until the backend's saved state contains `text`. The app saves a moment after a change, so a test that reloads the page
 * straight away can lose it; sleeping for a guessed time is flaky on slow runners, this waits for the save itself.
 */
export async function waitSaved(request: APIRequestContext, text: string) {
  await expect.poll(async () => (await (await request.get('/api/state', { headers: API })).text()).includes(text), { message: `the saved state never contained ${text}` }).toBe(true)
}

/** For projects at made-up URLs (e.g. GitHub ones): pretends the wizard's clone and detection worked, so nothing is fetched. */
export async function mockClone(page: Page) {
  await page.route('**/api/clone', (route) => route.fulfill({ json: { path: '/nowhere' } }))
  await page.route('**/api/probe', (route) => route.fulfill({ json: { devCommands: [], planetCreated: false } }))
}

/**
 * Runs the new-project wizard. Its last step asks a web project for its dev command and any other project for its run
 * command; whichever it is, it is cleared by default (so it is asked for when first needed) unless one is passed.
 */
export async function addProject(page: Page, origin = FIXTURE_URL, upstream?: string, devCommand = '', doneWhen?: string, contribute?: string | RegExp, runCommand = '') {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(origin)
  if (upstream) await dialog.getByLabel('Upstream repository URL').fill(upstream)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible({ timeout: 30000 })
  if (doneWhen) await dialog.getByRole('radio', { name: doneWhen }).check()
  // With an upstream the wizard pre-selects a pull request; tests that push by the global prompt need the push preset.
  if (contribute) await dialog.getByRole('radio', { name: contribute }).check()
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog.getByTestId('detected')).toBeVisible()
  // Only one of the two fields exists: the dev command for a detected web project, the run command otherwise.
  const devField = dialog.getByLabel('Dev server command')
  if (await devField.count()) {
    await devField.fill(devCommand)
    expect(runCommand).toBe('')
  } else {
    expect(devCommand).toBe('')
    await dialog.getByLabel('Run command').fill(runCommand)
  }
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(dialog).toBeHidden()
}

export const project = (page: Page, name: string) => page.locator('.project', { hasText: name })
/** A task's row by its internal name ("Task 1"), which stays put while its visible label changes to the agent's title. */
// The tooltip helper moves `title` to `data-tip` while the pointer is over an element, so match either.
export const taskRow = (page: Page, name: string) =>
  page.locator(`.task[title="${name}"], .task[title^="${name}: "], .task[data-tip="${name}"], .task[data-tip^="${name}: "]`)
export const prompt = (page: Page) => page.locator('form.input textarea')

/** On the task-type picker: types into the free text box, which opens the chat. The typed text is left there, as
 * emptying the box again would bring the picker back. */
export async function chooseFreeText(page: Page) {
  await prompt(page).fill('x')
  await expect(page.getByText('What kind of task is this?')).toBeHidden()
}

/** Opens the given project row's right-click menu and chooses New task. */
export async function clickNewTaskOn(row: Locator) {
  await row.click({ button: 'right' })
  await row.page().getByRole('menuitem', { name: 'New task' }).click()
}

/** Opens a project heading's right-click menu and chooses New task (first project by default, or 'last'). */
export async function clickNewTask(page: Page, which: 'first' | 'last' = 'first') {
  const rows = page.locator('.project-row')
  await (which === 'first' ? rows.first() : rows.last()).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'New task' }).click()
}

/** Adds a task and, for a type other than free text, chooses it. A free text task is left on the picker with an empty
 * prompt: typing into it (as `ask` does) is what chooses free text. */
export async function newTask(page: Page, type = 'Free text prompt') {
  await clickNewTask(page)
  if (type !== 'Free text prompt') await page.getByRole('button', { name: new RegExp(type) }).click()
  await expect(prompt(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled() // empty prompt
}

/** Types a prompt, sends it with Enter, and waits for the (fake) agent's reply. */
export async function ask(page: Page, text: string, expectReply = true) {
  await prompt(page).fill(text)
  await expect(prompt(page)).toHaveValue(text)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 }) // waits for the clone
  await prompt(page).press('Enter')
  if (expectReply) await expect(page.getByText(`You said: ${text}`)).toBeVisible()
}

/** Opens the settings dialog of the project's own cog (its overrides), as opposed to the global one at the bottom left. */
export async function openProjectSettings(page: Page) {
  await page.getByRole('button', { name: /^Settings for / }).first().click()
  return page.getByRole('dialog', { name: /^Project settings:/ })
}
