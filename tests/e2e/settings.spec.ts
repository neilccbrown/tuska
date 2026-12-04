import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('the cog at the bottom left opens a settings dialog, which closes again', async ({ page }) => {
  const cog = page.getByRole('button', { name: 'Settings' })
  const box = await cog.boundingBox()
  const viewport = page.viewportSize()!
  expect(box!.x).toBeLessThan(80)
  expect(box!.y).toBeGreaterThan(viewport.height - 80)

  await cog.click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'Interface' })).toHaveAttribute('aria-selected', 'true')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()

  await cog.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('the interface tab switches between light (default) and dark mode live and remembers it', async ({ page }) => {
  const html = page.locator('html')
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(255, 255, 255)')

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('radio', { name: 'Light mode' })).toBeChecked()
  await dialog.getByRole('radio', { name: 'Dark mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  expect(await bg()).toBe('rgb(13, 17, 23)')

  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')

  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('radio', { name: 'Light mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(255, 255, 255)')
})

test('the Prompts tab configures the Upload button centrally, with an optional per-project override', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const upload = page.getByRole('button', { name: 'Contribute' })
  await ask(page, 'dirty') // leaves uncommitted work, which is what enables Upload
  const send = page.getByRole('button', { name: 'Enter', exact: true })
  const sendBox = await send.boundingBox()
  const uploadBox = await upload.boundingBox()
  expect(uploadBox!.y).toBeLessThan(sendBox!.y)

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(dialog.getByLabel('Upload button prompt (all projects)')).toHaveValue('Commit and push to main')
  await dialog.getByLabel('Upload button prompt (all projects)').fill('Ship it centrally')
  const override = dialog.getByRole('checkbox', { name: 'Override Upload button prompt in this project' })
  const overrideText = dialog.getByLabel('Upload button prompt for this project')
  // The new-project wizard already chose this project's contribute command, so it starts as an override.
  await expect(override).toBeChecked()
  await expect(overrideText).toHaveValue('Commit and push to origin main, rebasing if necessary')
  await override.uncheck()
  await expect(overrideText).toBeDisabled()
  await override.check()
  await expect(overrideText).toBeEnabled()
  await overrideText.fill('Ship it here')
  await dialog.getByRole('button', { name: 'Close' }).click()

  await upload.click()
  await expect(page.getByText('You said: Ship it here')).toBeVisible()
})

test('additional instructions are added to the agent system prompt, centrally or per project', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const reply = page.locator('.transcript')
  await ask(page, 'which instructions')
  await expect(reply).toContainText('Instructions: none')

  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await dialog.getByLabel('Additional instructions (all projects)').fill('Use British spelling.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await ask(page, 'which instructions again')
  await expect(reply).toContainText('Instructions: Use British spelling.')

  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await dialog.getByRole('checkbox', { name: 'Override Additional instructions in this project' }).check()
  await dialog.getByLabel('Additional instructions for this project').fill('Be terse.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await ask(page, 'which instructions once more')
  await expect(reply).toContainText('Instructions: Be terse.')
})

test('Upload is only enabled while there is uncommitted or unpushed work', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const upload = page.getByRole('button', { name: 'Contribute' })
  await expect(upload).toBeDisabled() // a fresh clone has nothing to upload
  await ask(page, 'dirty')
  await expect(upload).toBeEnabled()
  await ask(page, 'just commit it') // committed but not pushed
  await expect(upload).toBeEnabled()
  await ask(page, 'push it') // everything is now on the remote
  await expect(upload).toBeDisabled()
})

// ---- Done: archive once CI has passed ----

/** Mocks the CI lookup for a pushed commit; the test chooses what it reports. */
async function mockCi(page: Page, reply: { state: string; runs?: number; failedName?: string }) {
  const s = { calls: 0, reply }
  await page.route('**/api/commit-ci', async (route) => {
    s.calls++
    await route.fulfill({ json: { runs: 1, ...s.reply } })
  })
  return s
}

/** Makes Upload really push (the fake agent pushes on the word "push") and quickens the CI waiting. */
async function setUpUploadThatPushes(page: Page, timing = { pollMs: 300, noCiGraceMs: 0 }) {
  await page.evaluate((t) => localStorage.setItem('tuska.ci-timing', JSON.stringify(t)), timing)
  await page.evaluate(() => localStorage.setItem('tuska.prompts', JSON.stringify({ upload: 'push it' })))
  await page.reload()
  await newTask(page)
  await ask(page, 'dirty') // uncommitted work, so that Upload is enabled
}

test('Upload turns into Done; once CI passes the task archives, with a banner and an icon meanwhile', async ({ page }) => {
  await addProject(page)
  const ci = await mockCi(page, { state: 'pending' })
  await setUpUploadThatPushes(page)

  await page.getByRole('button', { name: 'Contribute' }).click()
  const done = page.getByRole('button', { name: 'Done', exact: true })
  await expect(done).toBeEnabled() // immediately, even while the upload is still running
  await done.click()

  await expect(page.getByRole('status').filter({ hasText: 'Will archive once CI passes' })).toBeVisible()
  await expect(taskRow(page, 'Task 1').getByRole('img', { name: 'Will archive once CI passes' })).toBeVisible()
  await expect(taskRow(page, 'Task 1').locator('svg')).toHaveCount(1) // the clock replaces the status icon
  await expect(taskRow(page, 'Task 1').locator('svg').first()).toHaveAttribute('aria-label', 'Will archive once CI passes')
  await expect.poll(() => ci.calls).toBeGreaterThan(0)
  await expect(page.getByRole('status')).toContainText('waiting for CI on')
  await expect(page.locator('.archived-head')).toHaveCount(0) // not archived while CI is pending

  ci.reply = { state: 'passed' }
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
  await expect(page.getByText('Select a task')).toBeVisible()
})

test('with no CI for the commit, Done archives straight away', async ({ page }) => {
  await addProject(page)
  await mockCi(page, { state: 'none', runs: 0 })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
})

test('if CI fails the task is not archived, and the button goes back to Upload', async ({ page }) => {
  await addProject(page)
  await mockCi(page, { state: 'failed', failedName: 'build' })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('CI failed')
  await expect(page.getByRole('alert')).toContainText('build')
  await expect(page.locator('.archived-head')).toHaveCount(0)
  await expect(taskRow(page, 'Task 1').getByRole('img', { name: 'Will archive once CI passes' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Contribute' })).toBeVisible()
})

test('cancelling a pending Done keeps the task, and sending another prompt turns Done back into Upload', async ({ page }) => {
  await addProject(page)
  await mockCi(page, { state: 'pending' })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Will archive once CI passes')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeEnabled()

  await ask(page, 'one more thing')
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Contribute' })).toBeVisible()
})

test('the Interface tab switches the language live, falls back to English for untranslated text, and remembers it', async ({ page }) => {
  const html = page.locator('html')
  await expect(html).toHaveAttribute('lang', 'en')
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('combobox', { name: 'Language' }).selectOption('fr')

  await expect(html).toHaveAttribute('lang', 'fr')
  const frDialog = page.getByRole('dialog', { name: 'Paramètres' })
  await expect(frDialog).toBeVisible()
  await expect(frDialog.getByRole('radio', { name: 'Mode sombre' })).toBeVisible()
  await frDialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(frDialog.getByText('Upload button prompt')).toBeVisible() // not yet translated: English fallback

  await page.reload()
  await expect(html).toHaveAttribute('lang', 'fr')
  await expect(page.getByRole('button', { name: 'Paramètres' })).toBeVisible()
  await page.getByRole('button', { name: 'Paramètres' }).click()
  await frDialog.getByRole('combobox', { name: 'Langue' }).selectOption('en')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
})

test('French also translates the usage meter, New project and the Explain/Upload/Send buttons', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'dirty') // gives the usage meter a reading and enables Upload

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('combobox', { name: 'Language' }).selectOption('fr')
  await page.getByRole('dialog', { name: 'Paramètres' }).getByRole('button', { name: 'Fermer' }).click()

  await expect(page.locator('.usage .five .bars')).toHaveAttribute('title', /réinitialisation dans 2h/)
  await expect(page.locator('.usage .five .bars')).not.toHaveAttribute('title', /resets in/)
  await expect(page.getByRole('button', { name: '+ Ajouter un projet' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Expliquer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Téléverser' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Envoyer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toHaveCount(0)
})

test('German is offered in the language picker and translates the main screen', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'dirty')

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('combobox', { name: 'Language' }).selectOption('de')
  const dialog = page.getByRole('dialog', { name: 'Einstellungen' })
  await expect(dialog.getByRole('radio', { name: 'Dunkler Modus' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Schließen' }).click()

  await expect(page.locator('html')).toHaveAttribute('lang', 'de')
  await expect(page.locator('.usage .five .bars')).toHaveAttribute('title', /Zurücksetzung in 2h/)
  await expect(page.getByRole('button', { name: '+ Projekt hinzufügen' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Erklären' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hochladen' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Senden' })).toBeVisible()
})

test('the Git tab has a per-project target branch for diff calculation, defaulting to upstream/main and remembered', async ({ page, request }) => {
  await addProject(page)
  await newTask(page)
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Git' }).click()
  const field = dialog.getByRole('textbox', { name: 'Target branch for diff calculation' })
  await expect(field).toHaveValue('')
  await expect(field).toHaveAttribute('placeholder', 'upstream/main')
  await field.fill('origin/develop')
  await page.reload()
  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('tab', { name: 'Git' }).click()
  await expect(field).toHaveValue('origin/develop')
})

test('without a selected task the Git tab asks for one', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Git' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Target branch for diff calculation' })).toHaveCount(0)
  await expect(dialog.getByText('Select a task to set this for its project.')).toBeVisible()
})
