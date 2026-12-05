import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask, prompt } from './helpers'

type P = import('@playwright/test').Page
const progress = (page: P) => page.getByRole('button', { name: 'Check progress' })
const interrupt = (page: P) => page.getByRole('button', { name: 'Interrupt' })

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

test('while the agent runs, Interrupt is there at once and goes away afterwards', async ({ page }) => {
  await expect(progress(page)).toHaveCount(0)
  await ask(page, 'glacial one', false)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled() // Send stays (empty prompt), to queue messages
  await expect(progress(page)).toHaveCount(0) // only offered once the run has taken 15s
  await expect(interrupt(page)).toBeEnabled()
  await expect(page.getByText('You said: glacial one')).toBeVisible({ timeout: 20000 }) // the run finishes by itself
  await expect(progress(page)).toHaveCount(0)
  await expect(interrupt(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeVisible()
})

test('Progress? appears after 15s and shows an answer about the running agent without stopping it', async ({ page }) => {
  await ask(page, 'endless two', false)
  await expect(progress(page)).toHaveCount(0)
  await expect(progress(page)).toBeEnabled({ timeout: 20000 })
  await progress(page).click()
  const note = page.locator('.item.note')
  await expect(note).toContainText('Progress')
  await expect(note).toContainText('The request was: endless two')
  await expect(progress(page)).toBeEnabled() // can be asked again
  await expect(page.getByText('You said: endless two')).toBeVisible({ timeout: 20000 }) // the agent was not disturbed
})

test('a failed progress check says so', async ({ page }) => {
  await ask(page, 'endless progress-fail', false)
  await expect(progress(page)).toBeEnabled({ timeout: 20000 })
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

test('after an interrupt, the next run shows Interrupt again', async ({ page }) => {
  await ask(page, 'glacial four', false)
  await expect(page.locator('.item.tool .chip').first()).toBeVisible()
  await interrupt(page).click()
  await expect(page.locator('.item.note', { hasText: 'Interrupted' })).toBeVisible()
  await ask(page, 'glacial five', false)
  await expect(interrupt(page)).toBeEnabled()
  await page.waitForTimeout(1500) // a late exit from the interrupted run must not land on this one
  await expect(interrupt(page)).toBeEnabled()
})
