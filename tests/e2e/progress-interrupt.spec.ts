import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

type P = import('@playwright/test').Page
const progress = (page: P) => page.getByRole('button', { name: 'Progress?' })
const interrupt = (page: P) => page.getByRole('button', { name: 'Interrupt' })

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

test('while the agent runs, Send is replaced by Progress? and Interrupt; both go away afterwards', async ({ page }) => {
  await expect(progress(page)).toHaveCount(0)
  await ask(page, 'glacial one', false)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toHaveCount(0)
  await expect(progress(page)).toBeEnabled()
  await expect(interrupt(page)).toBeEnabled()
  await expect(page.getByText('You said: glacial one')).toBeVisible({ timeout: 20000 }) // the run finishes by itself
  await expect(progress(page)).toHaveCount(0)
  await expect(interrupt(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeVisible()
})

test('Progress? shows an answer about the running agent without stopping it', async ({ page }) => {
  await ask(page, 'glacial two', false)
  await progress(page).click()
  const note = page.locator('.item.note')
  await expect(note).toContainText('Progress')
  await expect(note).toContainText('The request was: glacial two')
  await expect(progress(page)).toBeEnabled() // can be asked again
  await expect(page.getByText('You said: glacial two')).toBeVisible({ timeout: 20000 }) // the agent was not disturbed
})

test('a failed progress check says so', async ({ page }) => {
  await ask(page, 'glacial progress-fail', false)
  await progress(page).click()
  await expect(page.locator('.item.note')).toContainText('Could not check progress')
  await expect(interrupt(page)).toBeEnabled()
})

test('Interrupt stops the run, frees the prompt box, and the next prompt carries on the same session', async ({ page }) => {
  await ask(page, 'glacial three', false)
  await expect(page.locator('.item.tool .chip').first()).toBeVisible() // the agent has started, so its session exists
  await interrupt(page).click()
  await expect(page.locator('.item.note', { hasText: 'Interrupted' })).toBeVisible()
  await expect(page.getByText('You said: glacial three')).toHaveCount(0)
  await expect(page.locator('.item.error')).toHaveCount(0) // a deliberate stop is not a failure
  await expect(interrupt(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled() // empty prompt, but back
  await ask(page, 'carry on')
  await expect(page.getByText('Session was resumed.')).toBeVisible()
  await expect(prompt(page)).toHaveValue('')
})

test('after an interrupt, the next run shows Progress? and Interrupt again', async ({ page }) => {
  await ask(page, 'glacial four', false)
  await expect(page.locator('.item.tool .chip').first()).toBeVisible()
  await interrupt(page).click()
  await expect(page.locator('.item.note', { hasText: 'Interrupted' })).toBeVisible()
  await ask(page, 'glacial five', false)
  await expect(progress(page)).toBeEnabled()
  await expect(interrupt(page)).toBeEnabled()
  await page.waitForTimeout(1500) // a late exit from the interrupted run must not land on this one
  await expect(interrupt(page)).toBeEnabled()
})
