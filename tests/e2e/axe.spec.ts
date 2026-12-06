import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

/** Runs axe on the page as it is, and fails with a readable list of what it found. */
async function expectNoViolations(page: Page, what: string) {
  // A control that is mid-fade (a tooltip, say) has a blended colour that axe would misjudge: scan the settled page.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' })
  await page.waitForTimeout(100)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const lines = violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n${v.nodes.slice(0, 4).map((n) => `    ${n.target.join(' ')} — ${(n.failureSummary ?? '').split('\n').slice(1, 2).join(' ').trim()}`).join('\n')}`)
  expect(lines, `${what}: accessibility violations`).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    test.beforeEach(async ({ page, request }) => {
      await freshApp(page, request)
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await addProject(page)
      await newTask(page)
    })

    test('a new task with the task-type picker', async ({ page }) => {
      await expectNoViolations(page, 'new task')
    })

    test('a conversation with a permission request', async ({ page }) => {
      await ask(page, 'approval please', false)
      await expect(page.locator('.item.approval .ask')).toContainText('needs your permission')
      await expectNoViolations(page, 'approval card')
    })

    test('a question from the agent', async ({ page }) => {
      await ask(page, 'ask-user-question please', false)
      await expect(page.locator('form.questions')).toBeVisible()
      await expectNoViolations(page, 'question card')
    })

    test('the task menu, Settings and the shortcut list', async ({ page }) => {
      await taskRow(page, 'Task 1').focus()
      await page.keyboard.press('Shift+F10')
      await expect(page.getByRole('menu')).toBeVisible()
      await expectNoViolations(page, 'context menu')
      await page.keyboard.press('Escape')

      await page.keyboard.press('ControlOrMeta+Shift+Comma')
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
      await expectNoViolations(page, 'settings')
      await page.keyboard.press('Escape')

      await page.keyboard.press('ControlOrMeta+Shift+Slash')
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
      await expectNoViolations(page, 'shortcut list')
    })

    test('a running task, the Engage pane and the file browser', async ({ page }) => {
      await ask(page, 'endless', false)
      await expect(page.locator('.item.tool .chip').first()).toBeVisible()
      await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible()
      await expectNoViolations(page, 'running task')
      await page.keyboard.press('ControlOrMeta+Shift+Period')
      await expect(page.getByRole('button', { name: 'Interrupt' })).toHaveCount(0)

      await page.keyboard.press('ControlOrMeta+Shift+E')
      await expect(page.getByRole('region', { name: /Engage/i })).toBeVisible()
      await expectNoViolations(page, 'engage pane')
      await page.keyboard.press('ControlOrMeta+Shift+E')

      await page.keyboard.press('ControlOrMeta+Shift+F')
      await expect(page.getByRole('tree')).toBeVisible()
      await expectNoViolations(page, 'file browser')
    })

    test('the new project dialog', async ({ page }) => {
      await page.getByRole('button', { name: '+ Add project' }).click()
      await expect(page.getByRole('dialog', { name: /New project/ })).toBeVisible()
      await expectNoViolations(page, 'new project dialog')
    })
  })
}
