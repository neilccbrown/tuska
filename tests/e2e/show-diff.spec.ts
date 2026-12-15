import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, openProjectSettings } from './helpers'

test.beforeEach(async ({ page, request }) => {
  await freshApp(page, request)
  await addProject(page)
  await newTask(page)
})

const dialog = (page: Page) => page.getByTestId('diff-dialog')

test('the agent can ask the app to show the diff, and it opens without any approval card', async ({ page }) => {
  await ask(page, 'make it dirty')
  await expect(page.getByTestId('diffstat')).toContainText('+1 -0')
  await expect(dialog(page)).toBeHidden()

  await ask(page, 'show-diff please')
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByTestId('diff-file').filter({ has: page.getByRole('heading', { name: 'dirty.txt' }) })).toHaveCount(1)
  await expect(page.locator('.item.approval')).toHaveCount(0) // allowed in advance: nothing to approve
})

test('the agent is told it is inside the app and that show_diff is allowed in advance', async ({ page }) => {
  await ask(page, 'show-diff please')
  await expect(page.getByText('Show diff: allowedInAdvance=true insideTuska=1')).toBeVisible()
})

test('each request reopens the diff after the user has closed it', async ({ page }) => {
  await ask(page, 'show-diff one')
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()

  await ask(page, 'show-diff two')
  await expect(dialog(page)).toBeVisible()
})

/** Starts a task in a project that uses another coding agent. */
async function useAgent(page: Page, agent: 'codex' | 'copilot' | 'pi') {
  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  await project.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await project.getByRole('combobox', { name: 'Coding agent for new tasks in this project' }).selectOption(agent)
  await project.getByRole('button', { name: 'Close' }).click()
  await newTask(page)
}

for (const [agent, report] of [
  ['codex', 'Show diff: tools=show_diff result=The diff is now open'],
  ['copilot', 'Show diff: tools=show_diff(no prompt) result=The diff is now open'],
  ['pi', 'show_diff ran.'],
] as const) {
  test(`${agent}: the agent can ask the app to show the diff too`, async ({ page }) => {
    await useAgent(page, agent)
    await expect(dialog(page)).toBeHidden()
    await ask(page, 'show-diff please', false)
    await expect(page.getByText(report, { exact: false })).toBeVisible()
    await expect(dialog(page)).toBeVisible()
    await expect(page.locator('.item.approval')).toHaveCount(0)
  })
}
