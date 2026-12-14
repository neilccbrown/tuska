import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, project, prompt, taskRow, chooseFreeText, clickNewTask } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

test('a new task clones the project and shows progress until it is ready', async ({ page }) => {
  await clickNewTask(page)
  // The header's buttons don't wait for a task type to be chosen.
  await expect(page.getByTestId('view-folder')).toBeVisible({ timeout: 20000 })
  await expect(page.getByTestId('open-terminal')).toBeVisible()
  await chooseFreeText(page)
  await expect(page.getByTestId('copy-path')).toHaveAttribute('title', /checkouts/, { timeout: 20000 }) // path appears once cloned
  await expect(page.getByTestId('copy-path')).toHaveAttribute('title', /origin/)
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/idle/)
})

test('a prompt gets a reply with folded tool chips, a verification box, and no cost while calibrating', async ({ page }) => {
  await newTask(page)
  await ask(page, 'implement the thing')

  // The reply is rendered as Markdown and the verification section is split out into its own box.
  await expect(page.locator('.item.assistant strong', { hasText: 'implement the thing' })).toBeVisible()
  await expect(page.locator('.item.verification')).toContainText('Ran ls and read README.md')
  await expect(page.locator('.item.assistant')).not.toContainText('Verification')

  // Nothing is hidden: the session line is a folded header, and there is no "show hidden" switch.
  await expect(page.locator('.item.session .head')).toContainText('Session started')
  await expect(page.getByText(/show \d+ hidden/)).toHaveCount(0)

  // Opened, the header is just "Verification" (the body repeats the first line); folded, it previews that line.
  const head = page.locator('.item.verification .head .title')
  await expect(head).toHaveText('Verification')
  await page.locator('.item.verification .head').click()
  await expect(head).toContainText('Verification — ')
  await expect(head).toContainText('and read README.md; both worked')
  await page.locator('.item.verification .head').click()
  await expect(head).toHaveText('Verification')
  await expect(page.locator('.item.assistant')).not.toContainText('task-meta') // the machine-readable block is never shown
  await expect(page.locator('.item.assistant')).not.toContainText('effort-estimate') // nor is the hidden effort estimate
  await expect(page.locator('.item.assistant')).not.toContainText('Fake estimate')

  // The agent reported the request resolved, so the task is done. Its usage is still calibrating, so nothing shows beside it.
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveCount(0)

  // Folded tool calls are chips with no success/failure marker, sharing one line.
  const chips = page.locator('.tools .chip')
  await expect(chips).toHaveText(['▶Bash', '▶Read'])
  await expect(page.locator('.tools svg.status')).toHaveCount(0)
  const [a, b] = await Promise.all([chips.nth(0).boundingBox(), chips.nth(1).boundingBox()])
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2)
  expect(b!.x).toBeGreaterThan(a!.x)
})

test('clicking a chip opens the tool call full-width, and the header folds it again', async ({ page }) => {
  await newTask(page)
  await ask(page, 'look around')
  const bash = page.locator('.item.tool').filter({ hasText: 'Bash' })

  await bash.locator('.chip').click()
  await expect(bash).toContainText('$ ls')
  await expect(bash).toContainText('README.md') // the command's output
  await expect(bash.locator('svg.status')).toBeVisible() // outcome is shown once opened

  // The other call is still a chip and wraps onto its own line below the opened box.
  // (Matched by its chip: the word "Read" also appears inside the file name README.md.)
  const read = page.locator('.item.tool').filter({ has: page.locator('.chip', { hasText: 'Read' }) })
  await expect(read).toBeVisible()
  expect((await read.boundingBox())!.y).toBeGreaterThan((await bash.boundingBox())!.y)

  await bash.locator('.head').click()
  await expect(bash.locator('.chip')).toBeVisible()
  await expect(bash).not.toContainText('$ ls')
})

test('a second prompt resumes the same session', async ({ page }) => {
  await newTask(page)
  await ask(page, 'first')
  await expect(page.getByText('Session was new')).toBeVisible()

  await ask(page, 'second')
  await expect(page.getByText('Session was resumed')).toBeVisible()
})

test('Interrupt shows while the agent works, and a message sent meanwhile is queued, then sent, and can be cancelled', async ({ page }) => {
  await newTask(page)
  await ask(page, 'slow one', false)
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/running/)
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible()
  await prompt(page).fill('another')
  await page.getByRole('button', { name: 'Enter', exact: true }).click()
  await prompt(page).fill('dropped')
  await prompt(page).press('Enter')
  const queued = page.getByTestId('queued-message')
  await expect(queued).toHaveCount(2)
  await queued.nth(1).getByRole('button', { name: 'Cancel this queued message' }).click()
  await expect(queued).toHaveCount(1)
  await expect(page.getByText('You said: slow one')).toBeVisible()
  await expect(page.getByText('You said: another')).toBeVisible({ timeout: 20000 }) // the queued message went out by itself
  await expect(queued).toHaveCount(0)
  await expect(page.getByText('You said: dropped')).toHaveCount(0)
})

test('messages queued behind a run that fails are held with a notice, and Send now sends them anyway', async ({ page }) => {
  await newTask(page)
  await ask(page, 'slow fail', false)
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible()
  for (const text of ['held one', 'held two']) {
    await prompt(page).fill(text)
    await prompt(page).press('Enter')
  }
  const queued = page.getByTestId('queued-message')
  const held = page.getByTestId('queue-held')
  await expect(queued).toHaveCount(2)
  await expect(held).toHaveCount(0) // waiting behind a working agent is not being held

  await expect(page.locator('.plain.error')).toHaveText('Simulated failure', { timeout: 20000 })
  await expect(held).toContainText('The last run failed, so the queued messages are on hold.')
  await expect(queued).toHaveCount(2) // nothing went out by itself
  await queued.nth(1).getByRole('button', { name: 'Cancel this queued message' }).click()
  await expect(held).toBeVisible() // one is still held

  await held.getByRole('button', { name: 'Send now' }).click()
  await expect(page.getByText('You said: held one')).toBeVisible({ timeout: 20000 })
  await expect(queued).toHaveCount(0)
  await expect(held).toHaveCount(0)
  await expect(page.getByText('You said: held two')).toHaveCount(0)
})

test('Force send now gives a queued message to the agent while it is still working', async ({ page }) => {
  await newTask(page)
  await ask(page, 'glacial one', false)
  await expect(page.locator('.item.tool').first()).toBeVisible() // the agent is under way
  for (const text of ['stays queued', 'hurry up']) {
    await prompt(page).fill(text)
    await prompt(page).press('Enter')
  }
  const queued = page.getByTestId('queued-message')
  await expect(queued).toHaveCount(2)
  const button = queued.nth(1).getByRole('button', { name: 'Force send now' })
  const [b, bubble] = await Promise.all([button.boundingBox(), queued.nth(1).locator('.queued-bubble').boundingBox()])
  expect(b!.x + b!.width).toBeLessThanOrEqual(bubble!.x) // to the left of the message
  await button.click()
  await expect(queued).toHaveCount(1) // only that one went
  await expect(page.locator('.user-bubble', { hasText: 'hurry up' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible()
  await expect(page.getByText('Also heard: hurry up')).toBeVisible({ timeout: 20000 }) // the same run took it in
  await expect(page.getByText('You interrupted the agent')).toHaveCount(0)
  await expect(page.getByText('You said: stays queued')).toBeVisible({ timeout: 20000 })
})

test('a failing run shows the error and marks the task as failed', async ({ page }) => {
  await newTask(page)
  await ask(page, 'please fail', false)
  await expect(page.locator('.plain.error')).toHaveText('Simulated failure')
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/error/)
})

test('the conversation and session survive a reload', async ({ page }) => {
  await newTask(page)
  await ask(page, 'remember me')
  await page.waitForTimeout(700) // let the debounced autosave run
  await page.reload()

  await expect(project(page, 'origin')).toBeVisible()
  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: remember me')).toBeVisible()
  await expect(page.locator('.item.verification')).toBeVisible()

  // ...and the saved session id is reused, so the next prompt resumes it.
  await ask(page, 'and again')
  await expect(page.getByText('Session was resumed')).toBeVisible()
})

test('selecting another task shows its own conversation and prompt draft', async ({ page }) => {
  await newTask(page)
  await ask(page, 'for task one')
  await clickNewTask(page)
  await chooseFreeText(page)
  await prompt(page).fill('draft for two')

  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: for task one')).toBeVisible()
  await taskRow(page, 'Task 2').click()
  await expect(prompt(page)).toHaveValue('draft for two')
  await expect(page.getByText('You said: for task one')).toHaveCount(0)
})

test('collapsing a project hides its tasks', async ({ page }) => {
  await clickNewTask(page)
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  await project(page, 'origin').click()
  await expect(taskRow(page, 'Task 1')).toBeHidden()
  await project(page, 'origin').click()
  await expect(taskRow(page, 'Task 1')).toBeVisible()
})

test('the Working indicator shows how long the run has taken, and drops it when the run ends', async ({ page }) => {
  await newTask(page)
  await ask(page, 'glacial one', false)
  const hint = page.locator('.hint', { hasText: 'Working' })
  await expect(hint).toHaveText(/^Working…\s*0s\s*Interrupt$/)
  await expect(hint).toHaveText(/^Working…\s*[1-9]s\s*Interrupt$/) // it ticks
  await expect(page.getByText('You said: glacial one')).toBeVisible({ timeout: 15000 })
  await expect(hint).toHaveCount(0)

  await ask(page, 'glacial two', false) // each run starts again from zero
  await expect(page.locator('.hint', { hasText: 'Working' })).toHaveText(/^Working…\s*[0-1]s\s*Interrupt$/)
})

test('a reply that mentions the task-meta tag in its prose is not truncated at the mention', async ({ page }) => {
  await newTask(page)
  await ask(page, 'talk about <task-meta> and then the tail end')
  await expect(page.locator('.transcript')).toContainText('and then the tail end')
  await expect(page.locator('.transcript')).toContainText('Session was new')
})

test('typing straight into a new task keeps every keypress', async ({ page }) => {
  await clickNewTask(page)
  await expect(prompt(page)).toBeFocused()
  // execCommand fires `input` with script still on the stack, so Vue cannot re-render between the two listeners on the
  // box: the case where reading the draft prop in the second one gives the text from before this keypress.
  for (const c of 'Once') await page.evaluate((c) => document.execCommand('insertText', false, c), c)
  await expect(prompt(page)).toHaveValue('Once')
})
