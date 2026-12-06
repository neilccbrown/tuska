import { expect, test } from '@playwright/test'
import { API, freshApp } from './helpers'

test.beforeEach(async ({ page, request }) => freshApp(page, request))

test('a one-model weekly limit gets its own line under the week, and only when there is one', async ({ page, request }) => {
  const meter = page.locator('.usage').first()
  await expect(meter.locator('.line.five')).toBeVisible()
  await expect(meter.locator('.line.model')).toHaveCount(0)

  // The browser build cannot probe usage, so the reading is put in the saved state, as the desktop app would have left it.
  // Two days from the end of the week: 5/7 of it, 71%, has passed.
  const week = { resetsAt: Math.round(Date.now() / 1000) + 2 * 86400, at: Date.now() }
  const usage = { sevenDay: { ...week, utilization: 0.75 }, modelWeeks: [{ model: 'Fable', ...week, utilization: 0.78 }], calibration: { costUsd: 0, points: 0 } }
  const res = await request.put('/api/state', { headers: API, data: JSON.stringify({ version: 1, projects: [], usage }) })
  expect(res.ok()).toBe(true)
  await page.reload()

  const line = meter.locator('.line.model')
  await expect(line).toHaveCount(1)
  await expect(line).toContainText('Fable')
  await expect(line).toContainText('78/71%')
  await expect(line.getByRole('progressbar', { name: 'Fable' })).toHaveAttribute('aria-valuenow', '78')
  await expect(meter.locator('.line').last()).toHaveClass(/model/)
})
