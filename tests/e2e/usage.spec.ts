import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow, chooseFreeText, clickNewTask, waitSaved } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const meter = (page: Page) => page.locator('.usage')
const cost = (page: Page) => taskRow(page, 'Task 1').locator('.cost')

test('before any prompt the meter says there is no reading yet', async ({ page }) => {
  await expect(meter(page)).toContainText('5h')
  await expect(meter(page)).toContainText('no reading yet')
})

test('after a prompt the meter shows the account’s 5-hour usage, its reset countdown and pace', async ({ page }) => {
  await ask(page, 'first prompt')
  const five = meter(page).locator('.five')
  await expect(five.locator('.pct')).toHaveText(/^40\/\d+%$/) // the fake account starts at 40%, shown as used/elapsed
  await expect(five.locator('.bars')).toHaveAttribute('aria-valuenow', '40')
  await expect(five.locator('.bars')).toHaveAttribute('title', /\nResets in 2h.* at \d{1,2}:\d{2}/) // window set to reset in 150 minutes
  await expect(five).not.toContainText('Resets in')                 // the countdown lives in the tooltip only
  await expect(five.locator('.track')).toHaveCount(2)               // usage bar above the time bar
  await expect(five.locator('.time .fill')).toHaveCSS('width', /.+/)
  await expect(five.locator('.bars')).toHaveClass(/\bok\b/)          // 40% used after 50% of the time: under pace
  await expect(five.locator('.rate')).toHaveText('· 16%/h')          // 40% over the 2.5h elapsed
  await expect(five.locator('.rate.fast')).toHaveCount(0)            // 16%/h is slower than an even 20%/h pace
})

test('shows the 7-day window as well', async ({ page }) => {
  await ask(page, 'weekly')
  const week = meter(page).locator('.week')
  await expect(week.locator('.pct')).toHaveText(/^32\/\d+%$/)
  await expect(week.locator('.bars')).toHaveAttribute('aria-valuenow', '32')
  await expect(week.locator('.bars')).toHaveAttribute('title', /\nResets \w{3}/) // absolute end, e.g. "Resets Sun, 18:00"
  await expect(week).not.toContainText('Resets')
  await expect(week.locator('.track')).toHaveCount(2)
  await expect(week.locator('.bars')).toHaveClass(/\bok\b/) // 32% used after ~57% of the week: under pace
  await expect(week.locator('.rate')).toHaveText(/· \d+%\/d/)
})

test('the meter keeps its last reading across a reload', async ({ page }) => {
  await ask(page, 'remember the meter')
  await expect(meter(page).locator('.five .pct')).toHaveText(/^40\/\d+%$/)
  await page.waitForTimeout(700) // let the debounced autosave run
  await page.reload()
  await expect(meter(page).locator('.five .pct')).toHaveText(/^40\/\d+%$/)
  await expect(meter(page).locator('.week .pct')).toHaveText(/^32\/\d+%$/)
})

test('the tooltip explains the reading and warns that it covers the whole account', async ({ page }) => {
  await ask(page, 'tooltip')
  const five = meter(page).locator('.five')
  for (const part of ['.label', '.bars', '.pct'])
    await expect(five.locator(part)).toHaveAttribute('title', /^Used 40%, \d+% of window elapsed\. This includes your entire account usage\./)
  await expect(five.locator('.rate')).toHaveAttribute('title', /Pace: 16% per hour/)
  await expect(meter(page).locator('.week .rate')).toHaveAttribute('title', /Pace: \d+% per day/)
})

test('a task shows nothing beside it while calibrating', async ({ page }) => {
  await ask(page, 'calibrating')
  await expect(cost(page)).toHaveCount(0)
})

test('once calibrated, tasks show an estimated share of the 5-hour window instead of dollars', async ({ page }) => {
  // The fake window is worth $100, so each [cost:1] run moves the meter exactly 1 point.
  for (let i = 1; i <= 7; i++) await ask(page, `step ${i} [cost:1]`)

  await expect(cost(page)).toHaveText('~7.0%') // 7 runs x $1 at 1 point per dollar
  await expect(cost(page)).toHaveAttribute('title', /Estimated at ~7\.0% of a 5-hour window \(about 1\.0 points per dollar/)
  await expect(cost(page)).toHaveAttribute('title', /Only an estimate/)
  await expect(meter(page).locator('.five .pct')).toHaveText(/^47\/\d+%$/) // 40% + 7 points
})

test('the conversion is shared: a second task is estimated with what the first one taught', async ({ page }) => {
  for (let i = 1; i <= 7; i++) await ask(page, `teach ${i} [cost:1]`)
  await expect(cost(page)).toHaveText('~7.0%')

  await clickNewTask(page)
  await chooseFreeText(page)
  await ask(page, 'second task [cost:2]')
  await expect(taskRow(page, 'Task 2').locator('.cost')).toHaveText('~2.0%')
})

test('calibration survives a reload', async ({ page, request }) => {
  for (let i = 1; i <= 7; i++) await ask(page, `persist ${i} [cost:1]`)
  await expect(cost(page)).toHaveText('~7.0%')
  await waitSaved(request, 'persist 7')
  await page.reload()
  await expect(cost(page)).toHaveText('~7.0%')
})
