import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt, taskRow, waitSaved } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const card = (page: Page) => page.locator('.item.approval')
const icon = (page: Page) => taskRow(page, 'Task 1').locator('svg.status')

/** Sends a prompt that makes the (fake) agent ask permission to run `make deploy`, and waits for the card. */
async function askForApproval(page: Page, text = 'approval please') {
  await ask(page, text, false)
  await expect(card(page).locator('.ask')).toContainText('needs your permission')
}

test('a command that needs permission shows an approval card and pauses the task', async ({ page }) => {
  await askForApproval(page)
  await expect(card(page)).toContainText('Bash')
  await expect(card(page).locator('.cmd')).toHaveText('$ make deploy')
  await expect(card(page)).toContainText('Deploy the site') // Claude's own description of the command
  await expect(card(page).locator('.buttons button')).toHaveText(['Allow once', 'Allow for this task', 'Deny'])
  await expect(card(page).locator('.head .title')).toHaveText('Permission needed — Bash make deploy')
  await expect(icon(page)).toHaveClass(/awaiting-input/) // waiting for you
})

test('while waiting, another prompt is only queued, Interrupt is offered, and the task cannot be archived', async ({ page }) => {
  await askForApproval(page)
  await prompt(page).fill('another thing')
  await page.getByRole('button', { name: 'Enter', exact: true }).click()
  await expect(page.getByTestId('queued-message')).toHaveCount(1) // held back, not sent
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeEnabled()
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeDisabled()
})

test('Allow once: the agent runs the command and the task finishes', async ({ page }) => {
  await askForApproval(page)
  await card(page).getByRole('button', { name: 'Allow once' }).click()

  await expect(page.getByText('You said: approval please')).toBeVisible() // the run completed
  await expect(icon(page)).toHaveClass(/done/)
  // The question folds into a one-line history entry.
  await expect(card(page).locator('.head .title')).toHaveText('Allowed — Bash make deploy')
  await expect(card(page).locator('.buttons')).toHaveCount(0)
  // ...and the command really ran.
  await page.locator('.item.tool').filter({ has: page.locator('.chip', { hasText: 'Bash' }) }).last().locator('.chip').click()
  await expect(page.locator('.item.tool.wide').last()).toContainText('deployed OK')
})

test('Deny: the agent is told no, and the refusal shows', async ({ page }) => {
  await askForApproval(page)
  await card(page).getByRole('button', { name: 'Deny' }).click()

  await expect(page.getByText('You said: approval please')).toBeVisible()
  await expect(card(page).locator('.head .title')).toHaveText('Denied — Bash make deploy')
  await expect(page.locator('.item.summary .title')).toContainText('1 denied')
  await expect(page.getByText('deployed OK')).toHaveCount(0)
})

test('Allow for this task: the same command is not asked about again', async ({ page }) => {
  await askForApproval(page)
  await card(page).getByRole('button', { name: 'Allow for this task' }).click()
  await expect(page.getByText('You said: approval please')).toBeVisible()
  await expect(card(page).locator('.head .title')).toHaveText('Allowed for this task — Bash make deploy')

  await ask(page, 'approval please again')
  await expect(card(page)).toHaveCount(1) // no second card: it was allowed automatically
  await expect(icon(page)).toHaveClass(/done/)
})

test('Allow once does not carry over: the next run asks again', async ({ page }) => {
  await askForApproval(page)
  await card(page).getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('You said: approval please')).toBeVisible()

  await askForApproval(page, 'approval one more time')
  await expect(card(page)).toHaveCount(2)
  await card(page).last().getByRole('button', { name: 'Deny' }).click()
})

test('a remembered permission survives a reload', async ({ page, request }) => {
  await askForApproval(page)
  await card(page).getByRole('button', { name: 'Allow for this task' }).click()
  await expect(page.getByText('You said: approval please')).toBeVisible()
  await waitSaved(request, 'approval please')
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await ask(page, 'approval after reload')
  await expect(card(page)).toHaveCount(1)
  await expect(icon(page)).toHaveClass(/done/)
})

test('reloading while a question is open cancels it and lets the run finish', async ({ page }) => {
  await askForApproval(page)
  await page.waitForTimeout(700) // let the pending card be saved
  await page.reload()
  await taskRow(page, 'Task 1').click()
  // The reloaded page can no longer show the old question; it answers "no" on the agent's behalf so it is not stuck.
  await expect(card(page).locator('.head .title')).toHaveText('Cancelled — Bash make deploy')
  await expect(page.getByText('You said: approval please')).toBeVisible({ timeout: 15000 })
  await prompt(page).fill('works again')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
})

test.describe('questions from the agent (AskUserQuestion)', () => {
  const q = (page: Page) => page.locator('.item.approval form.questions')

  test('shows the questions as a form, and sends the chosen answers back to the agent', async ({ page }) => {
    await ask(page, 'ask-user-question please', false)
    await expect(q(page).getByRole('group', { name: /Which flavour\?/ })).toBeVisible()
    await expect(q(page).getByRole('radio', { name: /Vanilla/ })).toBeFocused() // the keyboard lands on the first choice
    await expect(q(page).getByRole('button', { name: 'Send answers' })).toBeDisabled()
    await q(page).getByRole('radio', { name: /Mint/ }).check()
    await q(page).getByRole('checkbox', { name: /Nuts/ }).check()
    await q(page).getByRole('checkbox', { name: /Sauce/ }).check()
    await expect(q(page).getByRole('button', { name: 'Send answers' })).toBeEnabled()
    await q(page).getByRole('button', { name: 'Send answers' }).click()
    await expect(page.getByText('Answers: {"Which flavour?":"Mint","Which toppings?":"Nuts, Sauce"}')).toBeVisible()
    await expect(page.locator('.item.approval .head .title')).toHaveText('Answered — Which flavour?')
  })

  test('free text in "Other" counts as an answer, and Skip tells the agent the user declined', async ({ page }) => {
    await ask(page, 'ask-user-question one', false)
    await q(page).getByRole('radio', { name: /Vanilla/ }).check()
    await q(page).getByLabel('Other answer for: Which toppings?').fill('Sprinkles')
    await q(page).getByRole('button', { name: 'Send answers' }).click()
    await expect(page.getByText('"Which toppings?":"Sprinkles"')).toBeVisible()

    await ask(page, 'ask-user-question two', false)
    await q(page).last().getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByText('Questions skipped')).toBeVisible()
  })
})
