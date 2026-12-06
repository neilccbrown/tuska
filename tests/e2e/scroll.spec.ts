import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow, chooseFreeText, clickNewTask } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  // Enough conversation that the transcript overflows the pane.
  for (let i = 1; i <= 6; i++) await ask(page, `filler ${i}`)
})

const transcript = (page: Page) => page.locator('.transcript')
const distanceFromBottom = (page: Page) => transcript(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
const scrollTo = (page: Page, top: number | 'bottom') => transcript(page).evaluate((el, t) => { el.scrollTop = t === 'bottom' ? el.scrollHeight : t }, top)
const attached = (page: Page, text: string) => page.getByText(text).waitFor({ state: 'attached' })

test('follows new output when you are at the very bottom', async ({ page }) => {
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)
  await ask(page, 'slow follow along', false)
  await attached(page, 'You said: slow follow along')
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)
  await expect(page.getByText('You said: slow follow along')).toBeInViewport()
})

test('does not move you when you have scrolled up and new output arrives', async ({ page }) => {
  await ask(page, 'slow while reading', false)
  await expect(page.getByText('Working…')).toBeVisible() // the agent is mid-run
  await scrollTo(page, 0) // the reader goes back to the top of the conversation
  await attached(page, 'You said: slow while reading')
  await page.waitForTimeout(300) // give any (unwanted) scroll a chance to happen
  expect(await transcript(page).evaluate((el) => el.scrollTop)).toBe(0)
  expect(await distanceFromBottom(page)).toBeGreaterThan(100)
})

test('scrolling up only a little still counts as "not at the bottom"', async ({ page }) => {
  await ask(page, 'slow a bit up', false)
  await expect(page.getByText('Working…')).toBeVisible()
  await scrollTo(page, 'bottom')
  const bottom = await transcript(page).evaluate((el) => el.scrollTop)
  await scrollTo(page, bottom - 60)
  await attached(page, 'You said: slow a bit up')
  await page.waitForTimeout(300)
  expect(await distanceFromBottom(page)).toBeGreaterThan(50) // stayed put, did not snap down
})

test('scrolling back down to the bottom resumes following', async ({ page }) => {
  await ask(page, 'slow resume following', false)
  await expect(page.getByText('Working…')).toBeVisible()
  await scrollTo(page, 0)
  await page.waitForTimeout(100)
  await scrollTo(page, 'bottom') // back at the very bottom before the reply arrives
  await attached(page, 'You said: slow resume following')
  await expect.poll(() => distanceFromBottom(page)).toBeLessThanOrEqual(2)
})

test('sending your own prompt jumps to the bottom, even from further up', async ({ page }) => {
  await scrollTo(page, 0)
  await ask(page, 'my own message', false)
  await expect(page.locator('.user-bubble', { hasText: 'my own message' })).toBeInViewport()
})

test('queueing a message while the agent works scrolls down to show it, even from further up', async ({ page }) => {
  await ask(page, 'slow while queueing', false)
  await expect(page.getByText('Working…')).toBeVisible()
  const queued = page.getByTestId('queued-message')
  // From the bottom, and from further up.
  for (const [from, text] of [['bottom', 'queued from the bottom'], [0, 'queued from the top']] as const) {
    await scrollTo(page, from)
    await ask(page, text, false)
    await expect(queued.filter({ hasText: text })).toBeInViewport({ ratio: 1 })
  }
})

test('switching to another task starts at the bottom of its transcript', async ({ page }) => {
  await clickNewTask(page)
  await chooseFreeText(page)
  await ask(page, 'second task prompt')
  for (let i = 1; i <= 6; i++) await ask(page, `more ${i}`)

  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: filler 6')).toBeInViewport()
  await taskRow(page, 'Task 2').click()
  await expect(page.getByText('You said: more 6')).toBeInViewport()
})

test('switching back to a task restores where you had scrolled to', async ({ page }) => {
  await scrollTo(page, 0)
  await clickNewTask(page)
  await chooseFreeText(page)
  await ask(page, 'second task prompt')
  for (let i = 1; i <= 6; i++) await ask(page, `more ${i}`)
  await scrollTo(page, 40)
  const top = await transcript(page).evaluate((el) => el.scrollTop)

  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: filler 1')).toBeInViewport() // Task 1 was left scrolled to the top
  expect(await transcript(page).evaluate((el) => el.scrollTop)).toBe(0)
  await taskRow(page, 'Task 2').click()
  await expect(page.getByText('You said: second task prompt')).toBeAttached()
  await expect.poll(() => transcript(page).evaluate((el) => el.scrollTop)).toBe(top)
})
