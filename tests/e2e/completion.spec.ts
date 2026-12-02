import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

const icon = (page: import('@playwright/test').Page) => taskRow(page, 'Task 1').locator('svg.status')
const label = (page: import('@playwright/test').Page) => taskRow(page, 'Task 1').locator('.name')

test('a task the agent reports as resolved shows the done icon', async ({ page }) => {
  await newTask(page)
  await ask(page, 'rename the widget')
  await expect(icon(page)).toHaveClass(/done/)
})

test('a task waiting on the user stays awaiting input', async ({ page }) => {
  await newTask(page)
  await ask(page, 'a question for you')
  await expect(icon(page)).toHaveClass(/awaiting-input/)
})

test('an unfinished task stays awaiting input', async ({ page }) => {
  await newTask(page)
  await ask(page, 'something unfinished')
  await expect(icon(page)).toHaveClass(/awaiting-input/)
})

test('coming back to a done task reopens it, and it can finish again', async ({ page }) => {
  await newTask(page)
  await ask(page, 'first request')
  await expect(icon(page)).toHaveClass(/done/)

  await ask(page, 'slow follow-up', false)
  await expect(icon(page)).toHaveClass(/running/)
  await expect(icon(page)).toHaveClass(/done/) // the follow-up was resolved too

  await ask(page, 'now a question')
  await expect(icon(page)).toHaveClass(/awaiting-input/)
})

test('the left pane and the top of the main pane describe the task, not "Task 1"', async ({ page }) => {
  await newTask(page)
  await ask(page, 'tidy the imports')

  // Left: the agent's short title replaces "Task 1" (the old name is kept as a tooltip).
  await expect(label(page)).toHaveText('tidy the imports')
  await expect(taskRow(page, 'Task 1')).toHaveAttribute('title', /^Task 1: Fake description of: tidy the imports/)
  // Top of the main pane: the title in the heading and the description under it.
  await expect(page.locator('.chat header h2')).toHaveText('origin / tidy the imports')
  await expect(page.locator('.chat header .desc')).toHaveText('Fake description of: tidy the imports')
})

test('until the agent replies, the title and description come from the first prompt', async ({ page }) => {
  await newTask(page)
  await ask(page, 'slow and careful refactor of everything in the whole project please', false)
  await expect(label(page)).toHaveText(/^slow and careful refactor of everything.*…$/) // shortened provisional title
  await expect(page.locator('.chat header .desc')).toContainText('slow and careful refactor of everything in the whole project please')
  await expect(icon(page)).toHaveClass(/running/)
  await expect(label(page)).toHaveText('slow and careful') // then the agent's own title takes over
})

test('a follow-up does not rename the task', async ({ page }) => {
  await newTask(page)
  await ask(page, 'original goal here')
  await ask(page, 'something else entirely')
  await expect(label(page)).toHaveText('original goal here')
  await expect(page.locator('.chat header .desc')).toHaveText('Fake description of: original goal here')
})

test('a long description is clamped and expands on click', async ({ page }) => {
  await newTask(page)
  await ask(page, 'word '.repeat(150).trim())
  const desc = page.locator('.chat header .desc')
  const collapsed = (await desc.boundingBox())!.height
  await desc.click()
  expect((await desc.boundingBox())!.height).toBeGreaterThan(collapsed)
  await desc.click()
  expect((await desc.boundingBox())!.height).toBeCloseTo(collapsed, 0)
})

test('title, description and done state survive a reload', async ({ page }) => {
  await newTask(page)
  await ask(page, 'persist the title')
  await page.waitForTimeout(700)
  await page.reload()
  await expect(label(page)).toHaveText('persist the title')
  await expect(icon(page)).toHaveClass(/done/)
  await taskRow(page, 'Task 1').click()
  await expect(page.locator('.chat header .desc')).toContainText('Fake description of: persist the title')
})

test('a task with no prompt yet is still called Task N, with no description', async ({ page }) => {
  await newTask(page)
  await expect(label(page)).toHaveText('Task 1')
  await expect(page.locator('.chat header .desc')).toHaveCount(0)
  await expect(prompt(page)).toBeVisible()
})
