import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('the agent gets an allow-listed environment: no stray secrets, no approval token, but what the user passed through', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'which env')
  // The launching environment held NPM-token-like and cloud-secret-like variables; neither reaches the agent (or the
  // commands it runs). PATH and HOME do, and a variable named in TUSKA_ENV_PASSTHROUGH does. The launching environment
  // also carries CLAUDE_CODE_SUBPROCESS_ENV_SCRUB (see playwright.config.ts); it must not arrive, because it makes Claude
  // Code leave auto permission mode and ask about everything.
  await expect(page.locator('.transcript')).toContainText('Env: secret=absent cloud=absent passed=present approvalToken=absent path=present home=present scrub=unset')
})

test('the agent reads settings from the user only, never from the cloned repository (whose hooks would run unprompted)', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'which settings')
  await expect(page.locator('.transcript')).toContainText('Settings sources: user')
})
