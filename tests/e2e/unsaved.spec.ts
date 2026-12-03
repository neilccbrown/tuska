import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const mark = (page: Parameters<typeof taskRow>[0]) => taskRow(page, 'Task 1').locator('.unsaved')

test('no indicator while the checkout has nothing that exists only there', async ({ page }) => {
  await ask(page, 'look around')
  await expect(mark(page)).toHaveCount(0)
})

test('uncommitted changes are flagged after the run finishes', async ({ page }) => {
  await ask(page, 'make it dirty')
  await expect(mark(page)).toBeVisible()
  await expect(mark(page)).toHaveAttribute('title', /1 uncommitted change/)
})

test('committed but unpushed work is flagged, and clears once pushed', async ({ page }) => {
  await ask(page, 'just commit it')
  await expect(mark(page)).toHaveAttribute('title', /1 unpushed commit/)
  await ask(page, 'please push it')
  await expect(mark(page)).toHaveCount(0)
})

test('the header shows lines added/removed in the working copy', async ({ page }) => {
  await ask(page, 'look around')
  await expect(page.getByTestId('diffstat')).toContainText('+0 -0')
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
})
