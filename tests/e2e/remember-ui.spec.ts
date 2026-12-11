import { expect, test } from '@playwright/test'
import { WEB_URL } from './env'
import { addProject, freshApp, newTask } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

// Preferences that live in the browser's localStorage (docs/architecture.md, "Two places for state").

const heading = (page: import('@playwright/test').Page, i: number) => page.locator('.project-row .project').nth(i)

test('folded projects stay folded after a reload, and unfolded ones stay open', async ({ page }) => {
  await addProject(page)
  await addProject(page, WEB_URL)
  await expect(page.locator('.project-row')).toHaveCount(2)
  await newTask(page) // so there is a task list to hide

  const first = heading(page, 0)
  const second = heading(page, 1)
  await expect(first).toHaveAttribute('aria-expanded', 'true')
  await expect(second).toHaveAttribute('aria-expanded', 'true')

  await first.click()
  await expect(first).toHaveAttribute('aria-expanded', 'false')
  await expect(second).toHaveAttribute('aria-expanded', 'true')

  await page.reload()
  await expect(page.locator('.project-row')).toHaveCount(2)
  await expect(heading(page, 0)).toHaveAttribute('aria-expanded', 'false')
  await expect(heading(page, 1)).toHaveAttribute('aria-expanded', 'true')

  // Unfolding is remembered too.
  await heading(page, 0).click()
  await expect(heading(page, 0)).toHaveAttribute('aria-expanded', 'true')
  await page.reload()
  await expect(page.locator('.project-row')).toHaveCount(2)
  await expect(heading(page, 0)).toHaveAttribute('aria-expanded', 'true')
  await expect(heading(page, 1)).toHaveAttribute('aria-expanded', 'true')
})

test('stored fold state that is damaged is ignored', async ({ page }) => {
  await addProject(page)
  await page.evaluate(() => localStorage.setItem('tuska.collapsedProjects', '{"not":"a list"}'))
  await page.reload()
  await expect(heading(page, 0)).toHaveAttribute('aria-expanded', 'true')
  await page.evaluate(() => localStorage.setItem('tuska.collapsedProjects', '{broken'))
  await page.reload()
  await expect(heading(page, 0)).toHaveAttribute('aria-expanded', 'true')
})

test('the width of the task list is remembered after a reload', async ({ page }) => {
  const divider = page.getByRole('separator').first()
  const width = async () => Number(await divider.getAttribute('aria-valuenow'))
  const before = await width()
  await divider.focus()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  const after = await width()
  expect(after).toBeGreaterThan(before)

  await page.reload()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
  expect(await width()).toBe(after)
})
