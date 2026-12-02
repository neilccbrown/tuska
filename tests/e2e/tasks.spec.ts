import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, project, prompt, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

test('each task type pre-fills the prompt differently', async ({ page }) => {
  const cases: [string, RegExp | string][] = [
    ['Fix ticket / issue', 'Please fix the following issue: '],
    ['Free text prompt', ''],
    ['Address CI failure', /^The CI build is failing/],
  ]
  for (const [label, expected] of cases) {
    await page.getByRole('button', { name: 'New task' }).first().click({ force: true })
    await page.getByRole('button', { name: new RegExp(label) }).click()
    if (typeof expected === 'string') await expect(prompt(page)).toHaveValue(expected)
    else await expect(prompt(page)).toHaveValue(expected)
  }
  await expect(page.locator('.task')).toHaveCount(3)
})

test('a new task clones the project and shows progress until it is ready', async ({ page }) => {
  await page.getByRole('button', { name: 'New task' }).first().click({ force: true })
  await page.getByRole('button', { name: /Free text prompt/ }).click()
  await expect(page.locator('.meta code')).toContainText('checkouts', { timeout: 20000 }) // path appears once cloned
  await expect(page.locator('.meta code')).toContainText('origin')
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/idle/)
})

test('a prompt gets a reply with folded tool chips, a verification box, and a cost', async ({ page }) => {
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

  // The agent reported the request resolved, so the task is done; cost recorded.
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /^\$0\.0100 over/)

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

test('a second prompt resumes the same session and cost accumulates', async ({ page }) => {
  await newTask(page)
  await ask(page, 'first')
  await expect(page.getByText('Session was new')).toBeVisible()
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /^\$0\.0100 over/)

  await ask(page, 'second')
  await expect(page.getByText('Session was resumed')).toBeVisible()
  // Claude's own total would read $0.02 here; the per-task cost is the sum of per-prompt costs.
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /^\$0\.0200 over/)
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /2 prompts/)
})

test('send is disabled while the agent works, and the task shows as running', async ({ page }) => {
  await newTask(page)
  await ask(page, 'slow one', false)
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/running/)
  await prompt(page).fill('another')
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  await expect(page.getByText('You said: slow one')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
})

test('a failing run shows the error and marks the task as failed', async ({ page }) => {
  await newTask(page)
  await ask(page, 'please fail', false)
  await expect(page.locator('.plain.error')).toHaveText('Simulated failure')
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/error/)
})

test('the conversation, cost and session survive a reload', async ({ page }) => {
  await newTask(page)
  await ask(page, 'remember me')
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /^\$0\.0100 over/)
  await page.waitForTimeout(700) // let the debounced autosave run
  await page.reload()

  await expect(project(page, 'origin')).toBeVisible()
  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: remember me')).toBeVisible()
  await expect(page.locator('.item.verification')).toBeVisible()
  await expect(taskRow(page, 'Task 1').locator('.cost')).toHaveAttribute('title', /^\$0\.0100 over/)

  // ...and the saved session id is reused, so the next prompt resumes it.
  await ask(page, 'and again')
  await expect(page.getByText('Session was resumed')).toBeVisible()
})

test('selecting another task shows its own conversation and prompt draft', async ({ page }) => {
  await newTask(page)
  await ask(page, 'for task one')
  await page.getByRole('button', { name: 'New task' }).first().click({ force: true })
  await page.getByRole('button', { name: /Free text prompt/ }).click()
  await prompt(page).fill('draft for two')

  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: for task one')).toBeVisible()
  await taskRow(page, 'Task 2').click()
  await expect(prompt(page)).toHaveValue('draft for two')
  await expect(page.getByText('You said: for task one')).toHaveCount(0)
})

test('collapsing a project hides its tasks', async ({ page }) => {
  await page.getByRole('button', { name: 'New task' }).first().click({ force: true })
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
  await expect(hint).toHaveText(/^Working…\s*0s$/)
  await expect(hint).toHaveText(/^Working…\s*[1-9]s$/) // it ticks
  await expect(page.getByText('You said: glacial one')).toBeVisible({ timeout: 15000 })
  await expect(hint).toHaveCount(0)

  await ask(page, 'glacial two', false) // each run starts again from zero
  await expect(page.locator('.hint', { hasText: 'Working' })).toHaveText(/^Working…\s*[0-1]s$/)
})
