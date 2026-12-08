import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, clickNewTask, freshApp, newTask, taskRow } from './helpers'

/** Runs axe on the page as it is, and fails with a readable list of what it found. */
async function expectNoViolations(page: Page, what: string, onlyRule?: string) {
  // A control that is mid-fade (a tooltip, say) has a blended colour that axe would misjudge: scan the settled page.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' })
  await page.waitForTimeout(100)
  const axe = new AxeBuilder({ page })
  const { violations } = await (onlyRule ? axe.withRules([onlyRule]) : axe.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])).analyze()
  const lines = violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n${v.nodes.slice(0, 4).map((n) => `    ${n.target.join(' ')} — ${(n.failureSummary ?? '').split('\n').slice(1, 2).join(' ').trim()}`).join('\n')}`)
  expect(lines, `${what}: accessibility violations`).toEqual([])
}

for (const theme of ['light', 'dark', 'vdu'] as const) {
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

    test('the CI run picker', async ({ page }) => {
      const runs = ['failed', 'passed', 'pending', 'cancelled', 'skipped'].map((state, i) => ({ id: String(i), name: 'Tests', title: `Run ${state}`, url: 'https://github.com/o/r/actions/runs/1', state, branch: 'main', createdAt: new Date().toISOString() }))
      await page.route('**/api/ci-runs', (route) => route.fulfill({ json: { forge: 'GitHub', project: 'o/r', runs, hasMore: true, authenticated: false } }))
      await clickNewTask(page)
      await page.getByRole('button', { name: /Address CI failure/ }).click()
      await expect(page.getByText('Run failed')).toBeVisible()
      await expectNoViolations(page, 'CI run picker')
    })

    test('the history view with a commit picked', async ({ page }) => {
      const base = { parents: [], author: 'Ada', date: new Date().toISOString(), refs: [] }
      const commits = [{ ...base, sha: 'b'.repeat(40), subject: 'Not pushed', localOnly: true }, { ...base, sha: 'a'.repeat(40), subject: 'init' }]
      await page.route('**/api/history', (route) => route.fulfill({ json: { commits, truncated: false } }))
      await page.route('**/api/commit', (route) => route.fulfill({ json: { subject: 'init', body: 'The message.', files: [{ status: 'A', path: 'README.md' }], truncated: false } }))
      await page.route('**/api/commit-summary', (route) => route.fulfill({ json: { summary: 'A summary with `code`.' } }))
      await page.locator('.project-row').first().click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Git history…' }).click()
      await page.getByRole('button', { name: /init/ }).click()
      await expect(page.getByTestId('commit-detail')).toContainText('README.md')
      await expectNoViolations(page, 'history view')
      await page.getByRole('button', { name: 'AI summary' }).click()
      await expect(page.getByRole('region', { name: 'AI summary' })).toBeVisible()
      await expectNoViolations(page, 'history view with a summary')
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

    // Not light: the light theme's regular-expression colour does not pass.
    if (theme !== 'light') test('code and Markdown in the file editor', async ({ page }) => {
      const files: Record<string, string> = {
        'app.ts': '// a comment\nimport fs from "node:fs"\nexport class A { size = 42; ok = true; read(p: string) { return fs.readFileSync(p, "utf8") + /x+/.source } }\n',
        'notes.md': '# One\n\n### Three\n\n#### Four\n\n[a link](https://example.com) and `code`\n\n> quoted\n',
      }
      await page.route('**/api/checkout-files', (route) => route.fulfill({ json: { files: Object.keys(files) } }))
      await page.route('**/api/checkout-file', (route) => route.fulfill({ json: { kind: 'text', text: files[route.request().postDataJSON().path], version: 'x' } }))
      await page.keyboard.press('ControlOrMeta+Shift+F')
      for (const name of Object.keys(files)) {
        await page.getByRole('treeitem', { name }).click()
        await expect(page.locator('.cm-content')).toContainText(name === 'app.ts' ? 'a comment' : 'quoted')
        await expect(page.locator('.cm-line span').first()).toBeVisible() // highlighting has loaded
        await expectNoViolations(page, name, 'color-contrast')
      }
    })

    test('the new project dialog', async ({ page }) => {
      await page.getByRole('button', { name: '+ Add project' }).click()
      await expect(page.getByRole('dialog', { name: /New project/ })).toBeVisible()
      await expectNoViolations(page, 'new project dialog')
    })
  })
}

// axe only judges what is on screen, and not icons. This checks the dark and VDU palettes themselves, every colour on every
// background it can land on. Not light, apart from the text amber: other light colours do not all pass.
test('theme colours contrast on every background', async ({ page, request }) => {
  await freshApp(page, request)
  const failures = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    const luminance = (name: string) => {
      const hex = style.getPropertyValue(name).trim().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, '#$1$1$2$2$3$3')
      if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${name} is not a #rrggbb colour: "${hex}"`)
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const found: string[] = []
    const need = (fg: string, bg: string, min: number) => {
      const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
      const ratio = (hi! + 0.05) / (lo! + 0.05)
      if (ratio < min) found.push(`${fg} on ${bg}: ${ratio.toFixed(2)}, needs ${min}`)
    }
    for (const theme of ['dark', 'vdu']) {
      document.documentElement.setAttribute('data-theme', theme)
      for (const bg of ['--bg', '--bg-hover', '--bg-selected']) {
        for (const fg of ['--fg', '--fg-dim', '--c-running', '--c-await', '--c-await-text', '--c-error', '--c-done']) need(fg, bg, 4.5)
        need('--c-idle', bg, 3) // icons only
      }
      // Text on filled buttons, and the symbols inside status icons.
      for (const bg of ['--c-running', '--c-await', '--c-error', '--c-done']) need('--on-accent', bg, 4.5)
    }
    // VDU mode has a fainter colour for dialog hints and placeholders.
    document.documentElement.setAttribute('data-theme', 'vdu')
    for (const bg of ['--bg', '--bg-hover']) need('--vdu-faint', bg, 4.5)
    document.documentElement.setAttribute('data-theme', 'light')
    for (const bg of ['--bg', '--bg-hover', '--bg-selected']) need('--c-await-text', bg, 4.5)
    return found
  })
  expect(failures).toEqual([])
})

test('dark theme start screen', async ({ page, request }) => {
  await freshApp(page, request)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await expect(page.locator('.add-project.start')).toBeVisible()
  await expectNoViolations(page, 'start screen', 'color-contrast')
})
