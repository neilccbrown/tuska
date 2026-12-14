import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, project, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

const archivedHeader = (page: Page) => page.locator('.archived-head')
const contextMenu = async (page: Page, task: string) => taskRow(page, task).click({ button: 'right' })

test('a clean task archives immediately into a folded Archived section, and can be restored', async ({ page }) => {
  await newTask(page)
  await ask(page, 'nothing to see') // the fake agent changes no files
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()

  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.locator('.task')).toHaveCount(1) // still in the DOM, but inside the folded section
  await expect(archivedHeader(page)).toContainText('Archived (1)')
  await expect(taskRow(page, 'Task 1')).toBeHidden() // folded by default
  await expect(page.getByText('To get started, add a task to this project')).toBeVisible() // the archived task is deselected

  await archivedHeader(page).click()
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  await taskRow(page, 'Task 1').click() // old tasks can still be read
  await expect(page.getByText('You said: nothing to see')).toBeVisible()
  await expect(page.locator('.meta')).toContainText('(archived)')

  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Unarchive' }).click()
  await expect(archivedHeader(page)).toHaveCount(0)
  await expect(taskRow(page, 'Task 1')).toBeVisible()
})

test('unarchiving a task whose working copy was deleted restores it so Send works again', async ({ page }) => {
  await newTask(page)
  await ask(page, 'nothing to see')
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click() // clean, so the working copy is deleted
  await archivedHeader(page).click()
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Unarchive' }).click()
  await taskRow(page, 'Task 1').click()
  await page.getByPlaceholder(/Prompt/).fill('hello again')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
})

test('warns about uncommitted work, and only archives after confirmation', async ({ page }) => {
  await newTask(page)
  await ask(page, 'make it dirty') // the fake agent writes an untracked file into the checkout

  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Archive make it dirty?') // titled after the first prompt (the fake agent's 3-word title)
  await expect(dialog).toContainText('1 file with uncommitted changes')
  await expect(dialog.getByLabel(/Also delete the working copy/)).not.toBeChecked()

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(archivedHeader(page)).toHaveCount(0)
  await expect(taskRow(page, 'Task 1')).toBeVisible()

  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await dialog.getByRole('button', { name: 'Archive anyway' }).click()
  await expect(archivedHeader(page)).toContainText('Archived (1)')
})

test('Escape also cancels the warning', async ({ page }) => {
  await newTask(page)
  await ask(page, 'dirty again')
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(archivedHeader(page)).toHaveCount(0)
})

test('a task that is still running cannot be archived', async ({ page }) => {
  await newTask(page)
  await ask(page, 'slow work', false)
  await contextMenu(page, 'Task 1')
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
})

test('the context menu closes on an outside click', async ({ page }) => {
  await newTask(page)
  await contextMenu(page, 'Task 1')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.locator('.detail, .chat').first().click({ position: { x: 600, y: 300 } })
  await expect(page.getByRole('menu')).toBeHidden()
})

test('archived tasks and their folded state persist across a reload', async ({ page }) => {
  await newTask(page)
  await ask(page, 'keep this')
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await page.waitForTimeout(700)
  await page.reload()
  await expect(project(page, 'origin')).toBeVisible()
  await expect(archivedHeader(page)).toContainText('Archived (1)')
  await expect(taskRow(page, 'Task 1')).toBeHidden()
})

test('archiving a blank session removes it instead of keeping it in the archive', async ({ page }) => {
  await newTask(page) // never sent a prompt
  await expect(async () => { // the menu is built when opened, so reopen it until setup has finished
    await page.keyboard.press('Escape')
    await contextMenu(page, 'Task 1')
    await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeEnabled({ timeout: 500 })
  }).toPass()
  await page.getByRole('menuitem', { name: 'Archive' }).click()

  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(archivedHeader(page)).toHaveCount(0)
  await expect(page.locator('.task')).toHaveCount(0)
})

test('a working copy that cannot be deleted is reported, with where it is, until dismissed', async ({ page }) => {
  await newTask(page)
  await ask(page, 'nothing to see')
  await page.route('**/api/remove-checkout', (route) => route.fulfill({ status: 500, json: { error: 'EPERM, Permission denied' } }))
  const path = await page.getByTestId('copy-path').getAttribute('title')
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()

  const notice = page.getByTestId('removal-failure')
  await expect(notice).toContainText('Could not delete the working copy of nothing to see')
  await expect(notice).toContainText(path!)
  await expect(notice).toContainText('EPERM, Permission denied')
  await expect(archivedHeader(page)).toContainText('Archived (1)') // archived all the same
  await notice.getByRole('button', { name: 'Close' }).click()
  await expect(notice).toHaveCount(0)
})

test('an archived task keeps what a tool ran, but not its output', async ({ page }) => {
  await newTask(page)
  await ask(page, 'nothing to see')
  await contextMenu(page, 'Task 1')
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await archivedHeader(page).click()
  await taskRow(page, 'Task 1').click()
  await page.getByRole('button', { name: /Bash/ }).first().click()
  await expect(page.getByText('Output is not kept for archived tasks')).toBeVisible()
  await expect(page.locator('.transcript pre.in').first()).toHaveText('ls')
})
