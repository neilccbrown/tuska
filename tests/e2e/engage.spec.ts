import { expect, test } from '@playwright/test'
import { addProject, ask, chooseFreeText, clickNewTask, freshApp, newTask, taskRow } from './helpers'

type P = import('@playwright/test').Page
const engageButton = (page: P) => page.getByRole('button', { name: 'Engage', exact: true })
const pane = (page: P) => page.getByRole('region', { name: 'Engage' })
const engageBox = (page: P) => pane(page).getByRole('textbox', { name: 'Message to Engage' })
const engageSend = (page: P) => pane(page).getByRole('button', { name: 'Enter', exact: true })

/** Each earlier engagement's pill shows its name and, in small text, when its last message was (e.g. "· 5 Dec 2026, 4:55 PM"). */
const withTimes = (names: string[]) => names.map((n) => new RegExp(`^${n} · .*\\d:\\d\\d`))

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

test('Engage sits above Contribute and Enter, and opens nothing until clicked', async ({ page }) => {
  await ask(page, 'dirty')
  await expect(pane(page)).toHaveCount(0)
  const e = await engageButton(page).boundingBox()
  const u = await page.getByRole('button', { name: 'Contribute' }).boundingBox()
  const s = await page.getByRole('button', { name: 'Enter', exact: true }).boundingBox()
  expect(e!.y).toBeLessThan(u!.y)
  expect(u!.y).toBeLessThan(s!.y)
  await expect(page.getByRole('button', { name: 'Explain' })).toHaveCount(0)
})

test('it opens a second pane to the right, with starters, and toggles shut again', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await expect(pane(page)).toBeVisible()
  await expect(engageButton(page)).toHaveAttribute('aria-pressed', 'true')
  const main = (await page.locator('.chat').first().boundingBox())!
  const side = (await pane(page).boundingBox())!
  expect(side.x).toBeGreaterThanOrEqual(main.x + main.width - 4)
  for (const name of ['Review the change with me', 'Quiz me on these changes', 'Justify it to a senior', 'Weigh the alternatives', 'Predict, then check', 'Quiz me on the project']) {
    await expect(pane(page).getByRole('button', { name })).toBeVisible()
  }
  await engageButton(page).click()
  await expect(pane(page)).toHaveCount(0)
  await engageButton(page).click() // and back
  await pane(page).getByRole('button', { name: 'Close Engage' }).click()
  await expect(pane(page)).toHaveCount(0)
})

test('the splitter between the two panes can be dragged and moved with the keyboard', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  const dividers = page.getByRole('separator')
  await expect(dividers).toHaveCount(2)
  const divider = dividers.nth(1)
  const before = (await pane(page).boundingBox())!.width
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x - 120, box.y + 200, { steps: 5 })
  await page.mouse.up()
  const wider = (await pane(page).boundingBox())!.width
  expect(wider).toBeGreaterThan(before + 80)
  await divider.focus()
  await page.keyboard.press('ArrowRight') // moves the divider right: the right pane narrows
  expect((await pane(page).boundingBox())!.width).toBeLessThan(wider)
  // It cannot be dragged so far that the task's own pane disappears.
  const b2 = (await divider.boundingBox())!
  await page.mouse.move(b2.x + 2, b2.y + 200)
  await page.mouse.down()
  await page.mouse.move(5, b2.y + 200, { steps: 5 })
  await page.mouse.up()
  expect((await page.locator('.chat').first().boundingBox())!.width).toBeGreaterThanOrEqual(290)
})

test('a starter begins a separate read-only conversation, which the task never sees', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await pane(page).getByRole('button', { name: 'Quiz me on these changes' }).click()
  await expect(pane(page)).toContainText('Quiz me on the current change')
  await expect(engageBox(page)).toBeFocused() // the clicked button is gone, so the cursor goes to the reply box
  await expect(pane(page)).toContainText('Read-only: tools=Bash,Read,Grep,Glob mode=dontAsk approval=no')
  await expect(pane(page).getByRole('button', { name: 'Quiz me on these changes' })).toHaveCount(0) // the starters give way to the conversation
  await expect(page.locator('.chat .transcript')).not.toContainText('Quiz me on the current change')
  await expect(page.getByRole('button', { name: 'Enter', exact: true }).first()).toBeDisabled() // the task's own prompt is untouched
})

test('follow-up messages continue the same session; Enter sends and Shift+Enter does not', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await pane(page).getByRole('button', { name: 'Justify it to a senior' }).click()
  await expect(pane(page)).toContainText('Session was new')
  await engageBox(page).fill('my answer')
  await engageBox(page).press('Shift+Enter')
  await expect(engageBox(page)).toHaveValue('my answer\n')
  await engageBox(page).fill('my answer')
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('You said: my answer')
  await expect(pane(page)).toContainText('Session was resumed')
  await expect(engageBox(page)).toHaveValue('')
})

test('an empty message cannot be sent', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await expect(engageSend(page)).toBeDisabled()
  await engageBox(page).fill('   ')
  await expect(engageSend(page)).toBeDisabled()
})

test('a running answer can be interrupted', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('glacial please')
  await engageBox(page).press('Enter')
  await expect(pane(page).getByText('Thinking…')).toBeVisible()
  await pane(page).getByRole('button', { name: 'Interrupt' }).click()
  await expect(engageSend(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Interrupt' })).toHaveCount(0) // the task itself was never running
})

test('each task has its own pane and conversation', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('first task question')
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('You said: first task question')

  await clickNewTask(page)
  await chooseFreeText(page)
  await expect(pane(page)).toHaveCount(0) // the new task has not opened one
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toContainText('You said: first task question') // back to the first task: its pane was left open
  await taskRow(page, 'Task 2').click()
  await expect(pane(page)).toHaveCount(0)
})

test('it is disabled while the task is still choosing its type', async ({ page }) => {
  await clickNewTask(page)
  await expect(engageButton(page)).toBeDisabled()
})

test('Finish completes the engagement; the starters come back with earlier ones to resume', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  const finish = pane(page).getByRole('button', { name: 'Finish' })
  await expect(finish).toBeDisabled() // nothing to finish yet
  await expect(pane(page).locator('[data-resume]')).toHaveCount(0) // and nothing earlier to resume
  const b = (await finish.boundingBox())!
  await pane(page).getByRole('button', { name: 'Quiz me on these changes' }).click()
  await expect(pane(page)).toContainText('Session was new')
  expect((await engageSend(page).boundingBox())!.y).toBeGreaterThan(b.y) // Finish sits above Enter
  await finish.click()
  // A new session: all the starters again, the old conversation gone from view, and the old one offered small.
  await expect(pane(page).getByRole('button', { name: 'Review the change with me' })).toBeVisible()
  await expect(pane(page)).not.toContainText('Session was new')
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['Quiz me on these changes']))

  // A second engagement, finished too, with a free-text first message.
  await engageBox(page).fill('my own question')
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('Session was new') // a different session, not a continuation
  await finish.click()
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['Quiz me on these changes', 'my own question']))

  // Resuming the first continues its own session, and it leaves the list while open.
  await pane(page).locator('[data-resume]').first().click()
  await expect(pane(page)).toContainText('Quiz me on the current change')
  await expect(engageBox(page)).toBeFocused()
  await engageBox(page).fill('next answer')
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('Session was resumed')
  await expect(pane(page)).not.toContainText('my own question')
  await finish.click()
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['my own question', 'Quiz me on these changes']))
})

test('earlier engagements survive a reload, and Finish waits for a running answer', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('glacial thoughts')
  await engageBox(page).press('Enter')
  await expect(pane(page).getByRole('button', { name: 'Finish' })).toBeDisabled() // still answering
  await expect(pane(page).getByText('Thinking…')).toBeHidden({ timeout: 15000 })
  await pane(page).getByRole('button', { name: 'Finish' }).click()
  await expect(pane(page).locator('[data-resume]')).toHaveCount(1)
  await page.waitForTimeout(1500) // state is saved shortly after a change
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toBeVisible() // still open from before the reload
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['glacial thoughts']))
})

test('an engagement saved before times were recorded still shows when it last ran', async ({ page, request }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('old chat')
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('You said: old chat')
  await pane(page).getByRole('button', { name: 'Finish' }).click()
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['old chat']))
  // Strip the newer field from the saved state, as an older version of the app would have left it.
  await page.waitForTimeout(1500)
  const saved = JSON.parse(await (await request.get('/api/state', { headers: { 'x-tuska': '1' } })).text())
  for (const p of saved.projects) for (const t of p.tasks) for (const e of t.engagements ?? []) delete e.lastAt
  await request.put('/api/state', { headers: { 'x-tuska': '1' }, data: JSON.stringify(saved) })
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toBeVisible() // still open from before the reload
  await expect(pane(page).locator('[data-resume]')).toHaveText(withTimes(['old chat']))
})

test('the open pane is remembered across a restart, and so is a closed one', async ({ page, request }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await expect(pane(page)).toBeVisible()
  await page.waitForTimeout(1500) // state is saved shortly after a change
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toBeVisible()
  await expect(engageButton(page)).toHaveAttribute('aria-pressed', 'true')

  await pane(page).getByRole('button', { name: 'Close Engage' }).click()
  await page.waitForTimeout(1500)
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toHaveCount(0)
})

test('the splitter position is remembered across a restart', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  const divider = page.getByRole('separator').nth(1)
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x - 150, box.y + 200, { steps: 5 })
  await page.mouse.up()
  const dragged = (await pane(page).boundingBox())!.width
  expect(dragged).toBeGreaterThan(520)
  await page.waitForTimeout(1500)
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toBeVisible()
  expect(Math.abs((await pane(page).boundingBox())!.width - dragged)).toBeLessThan(3)
  // It applies to every task's pane, not just this one.
  await clickNewTask(page)
  await chooseFreeText(page)
  await engageButton(page).click()
  expect(Math.abs((await pane(page).boundingBox())!.width - dragged)).toBeLessThan(3)
})

test('unsent text is kept per task, across task switches, closing the pane and a reload', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('half a thought')

  await clickNewTask(page)
  await chooseFreeText(page)
  await engageButton(page).click()
  await expect(engageBox(page)).toHaveValue('') // another task's box is its own
  await taskRow(page, 'Task 1').click()
  await expect(engageBox(page)).toHaveValue('half a thought')

  await pane(page).getByRole('button', { name: 'Close Engage' }).click()
  await engageButton(page).click()
  await expect(engageBox(page)).toHaveValue('half a thought')

  await page.waitForTimeout(1500) // state is saved shortly after a change
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(engageBox(page)).toHaveValue('half a thought')

  // Once sent, it does not come back.
  await engageBox(page).press('Enter')
  await expect(pane(page)).toContainText('You said: half a thought')
  await page.waitForTimeout(1500)
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(pane(page)).toContainText('You said: half a thought')
  await expect(engageBox(page)).toHaveValue('')
})

test('choosing a starter or finishing leaves unsent text in the box', async ({ page }) => {
  await ask(page, 'hello')
  await engageButton(page).click()
  await engageBox(page).fill('for later')
  await pane(page).getByRole('button', { name: 'Quiz me on these changes' }).click()
  await expect(pane(page)).toContainText('Session was new')
  await expect(engageBox(page)).toHaveValue('for later')
  await pane(page).getByRole('button', { name: 'Finish' }).click()
  await expect(engageBox(page)).toHaveValue('for later')
})
