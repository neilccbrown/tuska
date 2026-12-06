import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt, taskRow } from './helpers'

const MOD = 'ControlOrMeta+Shift'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
  await newTask(page)
})

test('Mod+Shift+Up/Down move between tasks, from anywhere', async ({ page }) => {
  await taskRow(page, 'Task 1').click()
  await page.keyboard.press(`${MOD}+ArrowDown`)
  await expect(taskRow(page, 'Task 2')).toHaveClass(/selected/)
  await page.keyboard.press(`${MOD}+ArrowUp`)
  await expect(taskRow(page, 'Task 1')).toHaveClass(/selected/)
})

test('Mod+Shift+K makes a task, and Mod+Shift+L focuses the prompt box', async ({ page }) => {
  await page.keyboard.press(`${MOD}+K`)
  await expect(taskRow(page, 'Task 3')).toBeVisible()
  await taskRow(page, 'Task 1').click()
  await expect(prompt(page)).not.toBeFocused()
  await page.keyboard.press(`${MOD}+L`)
  await expect(prompt(page)).toBeFocused()
})

test('Mod+Shift+, opens Settings, and ? (outside text) opens the shortcut list', async ({ page }) => {
  await page.keyboard.press(`${MOD}+Comma`)
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('?')
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(help).toBeVisible()
  await expect(help.getByRole('row')).toHaveCount(14)
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)

  await prompt(page).click()
  await page.keyboard.type('?') // typing a question mark must not open help
  await expect(prompt(page)).toHaveValue('?')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press(`${MOD}+Slash`) // but the chord works in a text field
  await expect(help).toBeVisible()
})

test('Mod+Shift+Enter allows and Mod+Shift+Backspace denies a pending request', async ({ page }) => {
  await ask(page, 'approval please', false)
  await expect(page.locator('.item.approval .ask')).toContainText('needs your permission')
  await page.keyboard.press(`${MOD}+Enter`)
  await expect(page.getByText('You said: approval please')).toBeVisible()
  await expect(page.locator('.item.approval .head .title')).toHaveText('Allowed — Bash make deploy')

  await ask(page, 'approval again', false)
  await expect(page.locator('.item.approval .buttons')).toHaveCount(1)
  await page.keyboard.press(`${MOD}+Backspace`)
  await expect(page.locator('.item.approval .head .title').last()).toHaveText('Denied — Bash make deploy')
})

test('Mod+Shift+. and a double Escape interrupt a running agent', async ({ page }) => {
  await ask(page, 'endless', false)
  await expect(page.locator('.item.tool .chip').first()).toBeVisible() // the agent has started, so there is a session to stop
  await page.keyboard.press(`${MOD}+Period`)
  await expect(page.getByRole('button', { name: 'Interrupt' })).toHaveCount(0)

  await ask(page, 'endless again', false)
  await expect(page.locator('.item.tool .chip').nth(1)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible() // one is not enough
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Interrupt' })).toHaveCount(0)
})

test('Right Arrow opens the menu of a focused task row', async ({ page }) => {
  await taskRow(page, 'Task 1').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('menuitem').first()).toBeFocused()
})
