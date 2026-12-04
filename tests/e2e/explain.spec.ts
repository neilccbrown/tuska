import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

type P = import('@playwright/test').Page
const explain = (page: P) => page.getByRole('button', { name: 'Explain' })
const result = (page: P) => page.getByRole('region', { name: 'Explanation of the changes' })

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

test('Explain sits above Upload and Send', async ({ page }) => {
  await ask(page, 'dirty')
  const e = await explain(page).boundingBox()
  const u = await page.getByRole('button', { name: 'Contribute' }).boundingBox()
  const s = await page.getByRole('button', { name: 'Enter', exact: true }).boundingBox()
  expect(e!.y).toBeLessThan(u!.y)
  expect(u!.y).toBeLessThan(s!.y)
})

test('with nothing changed it says so without starting an agent', async ({ page }) => {
  await ask(page, 'hello')
  await explain(page).click()
  await expect(result(page)).toContainText('There are no changes to explain')
})

test('it explains uncommitted work using a separate read-only session, and can be dismissed', async ({ page }) => {
  await ask(page, 'dirty')
  await explain(page).click()
  await expect(result(page)).toContainText('Explained with tools=Bash,Read,Grep,Glob mode=dontAsk')
  await expect(result(page)).toContainText('<uncommitted_and_untracked>')
  await expect(result(page)).toContainText('dirty.txt')
  await expect(result(page)).toContainText('what a pull request filed right now would contain') // the built-in prompt
  await expect(page.getByText('Explained with tools')).toHaveCount(1)
  // The text is rendered as Markdown, so `inline code` becomes code, not literal backticks.
  await expect(result(page).locator('code', { hasText: 'src/components' }).first()).toBeVisible()
  await expect(result(page)).not.toContainText('`src/components`')
  // The default prompt asks for a short answer.
  await expect(result(page)).toContainText('Be brief')
  // It is not part of the task's conversation.
  await expect(page.locator('.transcript')).not.toContainText('Explained with tools')
  await result(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(result(page)).toBeHidden()
})

test('it also covers committed work that is not on the base branch', async ({ page }) => {
  await ask(page, 'commit')
  await explain(page).click()
  await expect(result(page)).toContainText('<commits_not_on_base>')
  await expect(result(page)).not.toContainText('<commits_not_on_base>\n(none)')
})

test('the prompt is configurable in Settings, and failures are shown', async ({ page }) => {
  await ask(page, 'dirty')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  const box = dialog.getByLabel('Explain button prompt (all projects)')
  await expect(box).toHaveValue('') // blank means the built-in default
  await box.fill('Be terse. explainer-fail')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await explain(page).click()
  await expect(result(page)).toContainText('explainer boom')
  await expect(explain(page)).toBeEnabled() // can try again
})
