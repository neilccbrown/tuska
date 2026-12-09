import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'
import { addProject, ask, newTask } from '../e2e/helpers'
import { repoWith, test } from './helpers'

// The browser suite runs axe against the dev server. The Electron window loads the built files from disk (file://), with
// its own CSP and fonts, so run it there too: a stylesheet that did not load would show up as colours axe cannot pass.

async function expectNoViolations(page: Page, what: string) {
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' })
  await new Promise((r) => setTimeout(r, 150))
  const { violations } = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const lines = violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n${v.nodes.slice(0, 4).map((n) => `    ${n.target.join(' ')}`).join('\n')}`)
  expect(lines, `${what}: accessibility violations`).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  test(`the ${theme} theme has no accessibility violations: empty app, a task, an approval request`, async ({ world }) => {
    test.setTimeout(180_000)
    const { page } = await world.launch()
    await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await expectNoViolations(page, 'the empty app')

    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await newTask(page)
    await expectNoViolations(page, 'a new task')

    await ask(page, 'approval please', false)
    await expect(page.locator('.item.approval .ask')).toContainText('needs your permission', { timeout: 30_000 })
    await expectNoViolations(page, 'an approval request')
  })
}
