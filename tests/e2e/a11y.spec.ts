import { expect, test } from '@playwright/test'
import { addProject, freshApp, newTask, prompt, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

test('Shift+F10 opens the task menu, arrows move within it, Escape returns focus to the row', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('Shift+F10')
  const items = page.getByRole('menuitem')
  await expect(items.first()).toBeFocused()
  const n = await items.count()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('End')
  await expect(items.nth(n - 1)).toBeFocused()
  await page.keyboard.press('ArrowDown') // wraps
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(taskRow(page, 'Task 1')).toBeFocused()
})

test('settings tabs follow the ARIA tabs pattern', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const tabs = page.getByRole('tab')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1')
  await tabs.first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(tabs.nth(1)).toBeFocused()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel')).toHaveAccessibleName(await tabs.nth(1).innerText())
})

test('the chat input has a name and the conversation is a live log', async ({ page }) => {
  await expect(prompt(page)).toHaveAccessibleName('Prompt')
  await expect(page.getByRole('log')).toBeVisible()
})

test('a tooltip shows when a button gets keyboard focus, and Escape dismisses it', async ({ page }) => {
  const cog = page.getByRole('button', { name: 'Settings', exact: true })
  await cog.focus() // programmatic focus is not :focus-visible, so no tip
  await expect(page.locator('.tooltip.visible')).toHaveCount(0)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab') // back onto the cog with the keyboard
  await expect(cog).toBeFocused()
  await expect(page.locator('.tooltip.visible')).toHaveText('Settings')
  await page.keyboard.press('Escape')
  await expect(page.locator('.tooltip.visible')).toHaveCount(0)
})
