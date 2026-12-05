import { expect, test } from '@playwright/test'
import { addProject, freshApp, newTask, prompt, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await newTask(page)
})

const focusedTitle = (page: import('@playwright/test').Page) => page.evaluate(() => document.activeElement?.getAttribute('title') ?? document.activeElement?.textContent?.trim() ?? '')

test('Up and Down move focus between the buttons of the task list', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('ArrowDown')
  await expect(taskRow(page, 'Task 2')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(taskRow(page, 'Task 1')).toBeFocused()
})

test('Home and End jump to the first and last button, and the ends do not wrap', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('End')
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeFocused()
  await page.keyboard.press('ArrowDown') // already last: stays
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeFocused()
  await page.keyboard.press('Home')
  const first = await focusedTitle(page)
  await page.keyboard.press('ArrowUp') // already first: stays
  expect(await focusedTitle(page)).toBe(first)
  await expect(taskRow(page, 'Task 1')).not.toBeFocused()
})

test('Enter selects the focused task but leaves focus in the list so the arrows keep working', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('Enter')
  await expect(taskRow(page, 'Task 1')).toHaveClass(/selected/)
  await expect(prompt(page)).not.toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(taskRow(page, 'Task 2')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(taskRow(page, 'Task 2')).toHaveClass(/selected/)
  await expect(taskRow(page, 'Task 2')).toBeFocused()
})

test('arrow keys with a modifier, or while typing in the prompt, are left alone', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(taskRow(page, 'Task 1')).toBeFocused()
  await prompt(page).fill('line one\nline two')
  await prompt(page).press('ArrowUp')
  await expect(prompt(page)).toBeFocused()
})

test('clicking New task puts the cursor in the new task prompt box', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.getByRole('button', { name: /\+ New .* task/ }).click()
  await expect(taskRow(page, 'Task 3')).toHaveClass(/selected/)
  await expect(prompt(page)).toBeFocused()
})
