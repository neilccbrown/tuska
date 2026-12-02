import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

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
  await expect(five.locator('.pct')).toHaveText('40%') // the fake account starts at 40%
  await expect(five.locator('.bar')).toHaveAttribute('aria-valuenow', '40')
  await expect(five).toContainText('resets in 2h')                  // window set to reset in 150 minutes
  await expect(five.locator('.rate')).toHaveText('· 16%/h')          // 40% over the 2.5h elapsed
  await expect(five.locator('.rate.fast')).toHaveCount(0)            // 16%/h is slower than an even 20%/h pace
})

test('shows the 7-day window as well', async ({ page }) => {
  await ask(page, 'weekly')
  const week = meter(page).locator('.week')
  await expect(week.locator('.pct')).toHaveText('32%')
  await expect(week).toContainText('resets')
})

test('the meter keeps its last reading across a reload', async ({ page }) => {
  await ask(page, 'remember the meter')
  await expect(meter(page).locator('.five .pct')).toHaveText('40%')
  await page.waitForTimeout(700) // let the debounced autosave run
  await page.reload()
  await expect(meter(page).locator('.five .pct')).toHaveText('40%')
  await expect(meter(page).locator('.week .pct')).toHaveText('32%')
})

test('the tooltip explains the reading and warns that it covers the whole account', async ({ page }) => {
  await ask(page, 'tooltip')
  await expect(meter(page)).toHaveAttribute('title', /whole account, including any other Claude use/)
  await expect(meter(page)).toHaveAttribute('title', /Pace: 16% per hour/)
})

test('a task shows a dimmed placeholder, with dollars only in the tooltip, while calibrating', async ({ page }) => {
  await ask(page, 'calibrating')
  await expect(cost(page)).toHaveText('…%')
  await expect(cost(page)).toHaveAttribute('title', /^\$0\.0100 over/)
  await expect(cost(page)).toHaveClass(/calibrating/)
  await expect(cost(page)).toHaveAttribute('title', /Calibrating: showing …%/)
})

test('once calibrated, tasks show an estimated share of the 5-hour window instead of dollars', async ({ page }) => {
  // The fake window is worth $100, so each [cost:1] run moves the meter exactly 1 point.
  for (let i = 1; i <= 7; i++) await ask(page, `step ${i} [cost:1]`)

  await expect(cost(page)).not.toHaveClass(/calibrating/)
  await expect(cost(page)).toHaveText('~7.0%') // 7 runs x $1 at 1 point per dollar
  await expect(cost(page)).toHaveAttribute('title', /Estimated at ~7\.0% of a 5-hour window \(about 1\.0 points per dollar/)
  await expect(cost(page)).toHaveAttribute('title', /Only an estimate/)
  await expect(meter(page).locator('.five .pct')).toHaveText('47%') // 40% + 7 points
})

test('the conversion is shared: a second task is estimated with what the first one taught', async ({ page }) => {
  for (let i = 1; i <= 7; i++) await ask(page, `teach ${i} [cost:1]`)
  await expect(cost(page)).toHaveText('~7.0%')

  await page.getByRole('button', { name: 'New task' }).first().click({ force: true })
  await page.getByRole('button', { name: /Free text prompt/ }).click()
  await ask(page, 'second task [cost:2]')
  await expect(taskRow(page, 'Task 2').locator('.cost')).toHaveText('~2.0%')
  await expect(taskRow(page, 'Task 2').locator('.cost')).not.toHaveClass(/calibrating/)
})

test('calibration survives a reload', async ({ page }) => {
  for (let i = 1; i <= 7; i++) await ask(page, `persist ${i} [cost:1]`)
  await expect(cost(page)).toHaveText('~7.0%')
  await page.waitForTimeout(700)
  await page.reload()
  await expect(cost(page)).toHaveText('~7.0%')
})
