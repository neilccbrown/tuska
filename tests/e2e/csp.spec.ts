import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

test('the page has a Content-Security-Policy that blocks injected scripts but not the app', async ({ page, request }) => {
  const violations: string[] = []
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text()) })
  await freshApp(page, request)

  // The app itself works under the policy: a project and a task can be created and talk to the backend.
  await addProject(page)
  await newTask(page)
  await ask(page, 'hello')
  expect(violations).toEqual([])

  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  expect(csp).toContain("script-src 'self'")
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/)

  // Script injected into the page is refused. (eval is not probed here: code run by page.evaluate is exempt from the policy.)
  const injected = await page.evaluate(() => {
    const s = document.createElement('script')
    s.textContent = 'window.__injected = true'
    document.body.append(s)
    return !!(window as unknown as { __injected?: boolean }).__injected
  })
  expect(injected).toBe(false)
})
