import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const stat = (page: Parameters<typeof taskRow>[0]) => taskRow(page, 'Task 1').getByTestId('task-diffstat')

test('no diffstat while the checkout matches upstream', async ({ page }) => {
  await ask(page, 'look around')
  await expect(stat(page)).toHaveCount(0)
})

test('uncommitted changes show +N / -X in the task row after the run finishes', async ({ page }) => {
  await ask(page, 'make it dirty')
  await expect(stat(page)).toBeVisible()
  await expect(stat(page)).toContainText('+1')
  await expect(stat(page)).toHaveAttribute('title', /1 uncommitted change/)
})

test('committed but unpushed work still counts against upstream', async ({ page }) => {
  await ask(page, 'just commit it')
  await expect(stat(page)).toHaveAttribute('title', /1 unpushed commit/)
})

test('the header shows lines added/removed against upstream', async ({ page }) => {
  await ask(page, 'look around')
  await expect(page.getByTestId('diffstat')).toContainText('+0 -0')
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
})
