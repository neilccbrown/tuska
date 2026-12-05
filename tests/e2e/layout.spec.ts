import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
})

// Regression: flex items with overflow:hidden used to shrink to zero height once the transcript
// overflowed, leaving opened tool boxes invisible.
test('opened tool boxes keep their height when the transcript overflows the pane', async ({ page }) => {
  await newTask(page)
  for (let i = 1; i <= 7; i++) await ask(page, `prompt number ${i}`)

  const transcript = page.locator('.transcript')
  const { scrollHeight, clientHeight } = await transcript.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }))
  expect(scrollHeight).toBeGreaterThan(clientHeight) // it really does overflow

  const firstBash = page.locator('.item.tool').filter({ has: page.locator('.chip', { hasText: 'Bash' }) }).first()
  await firstBash.locator('.chip').click()
  const opened = page.locator('.item.tool.wide').first()
  await expect(opened).toContainText('$ ls')
  await expect(opened.locator('.summary')).toHaveText('Checking what ls reports')
  expect((await opened.boundingBox())!.height).toBeGreaterThan(40)
  await expect(opened.locator('pre')).toBeVisible()
  expect((await opened.locator('pre').boundingBox())!.height).toBeGreaterThan(20)

  // Items placed directly in the scrolling column are the ones that used to be squashed: bordered boxes such as
  // Verification and the run summary (overflow:hidden), as well as plain messages. None may collapse.
  for (const sel of ['.item.assistant', '.item.verification', '.item.summary']) {
    const items = await page.locator(sel).all()
    expect(items.length, sel).toBeGreaterThan(0)
    for (const item of items) expect((await item.boundingBox())!.height, sel).toBeGreaterThan(15)
  }
})

test('the transcript scrolls to the newest message', async ({ page }) => {
  await newTask(page)
  for (let i = 1; i <= 7; i++) await ask(page, `scroll test ${i}`)
  await expect(page.getByText('You said: scroll test 7')).toBeInViewport()
})

test('Enter sends and Shift+Enter inserts a newline', async ({ page }) => {
  await newTask(page)
  await prompt(page).fill('line one')
  await prompt(page).press('Shift+Enter')
  await prompt(page).pressSequentially('line two')
  await expect(prompt(page)).toHaveValue('line one\nline two')
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 20000 })
  await prompt(page).press('Enter')
  await expect(page.locator('.user-bubble')).toHaveText('line one\nline two')
  await expect(prompt(page)).toHaveValue('') // cleared after sending
})

// The base font was 13px; it is now 20% larger.
test('the base font size is set once on the root and everything scales from it', async ({ page }) => {
  const size = (sel: string) => page.evaluate((s) => parseFloat(getComputedStyle(document.querySelector(s)!).fontSize), sel)
  expect(await size('html')).toBe(15.6)
  expect(await size('body')).toBe(15.6)
  const before = await size('.add-project')
  await page.evaluate(() => { document.documentElement.style.fontSize = '31.2px' })
  expect(await size('.add-project')).toBeCloseTo(before * 2, 1) // sizes follow the root
})

test('in a narrow pane the model and effort dropdowns shrink to just their names', async ({ page }) => {
  await newTask(page)
  const model = page.getByTestId('model-select')
  const effort = page.getByTestId('effort-select')
  const wide = (await model.boundingBox())!.width
  await expect(model.locator('xpath=..')).not.toHaveClass(/compact/)

  await page.setViewportSize({ width: 760, height: 800 }) // leaves the chat well under 520px beside the task list
  await expect(model.locator('xpath=..')).toHaveClass(/compact/)
  await expect(effort.locator('xpath=..')).toHaveClass(/compact/)
  expect((await model.boundingBox())!.width).toBeLessThan(wide - 20)
  await expect(model.locator('xpath=..')).toHaveAttribute('data-face', 'Model')
  await expect(effort.locator('xpath=..')).toHaveAttribute('data-face', 'Effort')
  await expect(model).toHaveAttribute('title', /now: /) // the current choice moves to the tooltip
  await model.selectOption({ index: 1 }) // and they still work
  await expect(model).not.toHaveValue('')

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(model.locator('xpath=..')).not.toHaveClass(/compact/)
  await expect(model).not.toHaveAttribute('title', /now: /)

  // Not narrow by the numbers (the header is over 520px), but the dropdowns would still take a big share of it.
  await page.setViewportSize({ width: 860, height: 800 })
  await expect(model.locator('xpath=..')).toHaveClass(/compact/)
  expect((await page.locator('.chat header').boundingBox())!.width).toBeGreaterThan(560)
  // And the title keeps room: it stays on one line.
  expect((await page.locator('.chat header h2').boundingBox())!.height).toBeLessThan(30)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(model.locator('xpath=..')).not.toHaveClass(/compact/)
})
