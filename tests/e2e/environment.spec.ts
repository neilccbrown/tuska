import { expect, test } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('the agent gets an allow-listed environment: no stray secrets, no approval token, but what the user passed through', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'which env')
  // The launching environment held NPM-token-like and cloud-secret-like variables; neither reaches the agent (or the
  // commands it runs). PATH and HOME do, a variable named in TUSKA_ENV_PASSTHROUGH does, and Claude Code is told to
  // scrub its own credentials from the commands it runs.
  await expect(page.locator('.transcript')).toContainText('Env: secret=absent cloud=absent passed=present approvalToken=absent path=present home=present scrub=1')
})
