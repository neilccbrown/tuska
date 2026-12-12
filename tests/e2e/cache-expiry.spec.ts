import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await page.clock.install()
  await freshApp(page, request)
})

test('a red bar grows beside the task status as its prompt cache nears expiry', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'hello there')
  const row = taskRow(page, 'Task 1')
  await expect(row.getByRole('img', { name: 'Done' })).toBeVisible()
  const bar = row.getByTestId('cache-expiry')
  const height = () => bar.locator('.fill').evaluate((e) => e.getBoundingClientRect().height)
  await expect(bar).toHaveCount(0)

  await page.clock.fastForward('29:00')
  await expect(bar).toHaveCount(0)

  await page.clock.fastForward('14:30') // about 72%: half grown
  await expect(bar).toHaveAttribute('aria-label', /expires in about 1\d min/)
  await expect.poll(height).toBeGreaterThan(6)
  expect(await height()).toBeLessThan(10)

  await page.clock.fastForward('14:00') // past 95%
  await expect(bar).toHaveAttribute('aria-label', /is about to expire/)
  await expect.poll(height).toBe(16)

  await page.clock.fastForward('05:00') // expired
  await expect(bar).toHaveAttribute('aria-label', /has expired/)
  await expect.poll(height).toBe(16)

  // Hovering explains it, rather than showing the row's own tooltip.
  await bar.hover()
  await page.clock.runFor(500)
  await expect(page.getByRole('tooltip')).toContainText('By Tuska’s estimate, the prompt cache has expired.')
})
