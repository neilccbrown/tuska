import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, openProjectSettings, project, taskRow } from './helpers'
import { FIXTURE_URL } from './env'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

test('the cog at the bottom left opens a settings dialog, which closes again', async ({ page }) => {
  const cog = page.getByRole('button', { name: 'Settings', exact: true })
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

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('radio', { name: 'Light mode' })).toBeChecked()
  await dialog.getByRole('radio', { name: 'Dark mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  expect(await bg()).toBe('rgb(13, 17, 23)')

  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'dark')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await dialog.getByRole('radio', { name: 'Light mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(255, 255, 255)')
})

test('VDU mode is green monospace on black, with square buttons, and is remembered', async ({ page }) => {
  const html = page.locator('html')
  const style = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const s = getComputedStyle(el)
    return { color: s.color, background: s.backgroundColor, font: s.fontFamily, radius: s.borderRadius, caps: s.textTransform }
  })
  const open = () => page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })

  await open()
  await dialog.getByRole('radio', { name: 'VDU mode' }).check()
  await expect(html).toHaveAttribute('data-theme', 'vdu')
  expect((await style('dialog[open] .hint')).color).toBe('rgb(92, 138, 104)') // clearly dimmer than the main green
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  expect(await dialog.locator('textarea[placeholder]').first().evaluate((el) => getComputedStyle(el, '::placeholder').color)).toBe('rgb(92, 138, 104)')
  expect(await style('body')).toMatchObject({ color: 'rgb(51, 255, 102)', background: 'rgb(0, 0, 0)' })
  expect((await style('body')).font).toContain('monospace')
  await page.keyboard.press('Escape')
  expect((await style('.brand-name')).font).toContain('Courier')
  expect(await style('.add-project.start')).toMatchObject({ color: 'rgb(51, 255, 102)', background: 'rgb(0, 0, 0)', radius: '0px', caps: 'uppercase' })

  await page.reload()
  await expect(html).toHaveAttribute('data-theme', 'vdu')

  await open()
  await expect(dialog.getByRole('radio', { name: 'VDU mode' })).toBeChecked()
  await dialog.getByRole('radio', { name: 'Light mode' }).check()
  await page.keyboard.press('Escape')
  expect(await style('.add-project.start')).toMatchObject({ caps: 'none', radius: '4px' })
})

test('VDU mode shows project names in yellow', async ({ page }) => {
  await addProject(page)
  const name = page.locator('.project-row .project').first()
  await expect(name).not.toHaveCSS('color', 'rgb(255, 238, 0)')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('radio', { name: 'VDU mode' }).check()
  await expect(name).toHaveCSS('color', 'rgb(255, 238, 0)')
})

test('in the project dialog, AI dropdowns look disabled and show the global default until overridden', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'AI' }).click()
  await global.getByRole('combobox', { name: 'Default model' }).selectOption('sonnet')
  await global.getByRole('button', { name: 'Close' }).click()

  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  const select = project.getByRole('combobox', { name: 'Model for this project' })
  const override = project.getByRole('checkbox', { name: 'Override Model in this project' })
  await expect(override).not.toBeChecked()
  await expect(select).toBeDisabled()
  await expect(select).toHaveValue('sonnet')
  await expect(select).toHaveCSS('opacity', '0.5')
  await override.check()
  await expect(select).toBeEnabled()
  await expect(select).toHaveCSS('opacity', '1')
  await override.uncheck()
  await expect(select).toBeDisabled()
  await expect(select).toHaveValue('sonnet')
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

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(dialog.getByLabel('Contribute button prompt (all projects)')).toHaveValue('Commit and push to main')
  await dialog.getByLabel('Contribute button prompt (all projects)').fill('Ship it centrally')
  await expect(dialog.getByRole('checkbox', { name: /Override/ })).toHaveCount(0) // overrides live in the project's own dialog
  await dialog.getByRole('button', { name: 'Close' }).click()
  const projectDialog = await openProjectSettings(page)
  await projectDialog.getByRole('tab', { name: 'Prompts' }).click()
  const override = projectDialog.getByRole('checkbox', { name: 'Override Contribute button prompt in this project' })
  const overrideText = projectDialog.getByLabel('Contribute button prompt for this project')
  // The new-project wizard already chose this project's contribute command, so it starts as an override.
  await expect(override).toBeChecked()
  await expect(overrideText).toHaveValue('Commit and push to origin main, rebasing if necessary')
  await override.uncheck()
  await expect(overrideText).toBeDisabled()
  await override.check()
  await expect(overrideText).toBeEnabled()
  await overrideText.fill('Ship it here')
  await projectDialog.getByRole('button', { name: 'Close' }).click()

  await upload.click()
  await expect(page.getByText('You said: Ship it here')).toBeVisible()
})

test('additional instructions are added to the agent system prompt, centrally or per project', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const reply = page.locator('.transcript')
  await ask(page, 'which instructions')
  await expect(reply).toContainText('Instructions: none')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await dialog.getByLabel('Additional instructions (all projects)').fill('Use British spelling.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await ask(page, 'which instructions again')
  await expect(reply).toContainText('Instructions: Use British spelling.')

  const projectDialog = await openProjectSettings(page)
  await projectDialog.getByRole('tab', { name: 'Prompts' }).click()
  await projectDialog.getByRole('checkbox', { name: 'Override Additional instructions in this project' }).check()
  await projectDialog.getByLabel('Additional instructions for this project').fill('Be terse.')
  await projectDialog.getByRole('button', { name: 'Close' }).click()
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
  await expect(upload).toBeHidden()
  // A push made in chat, not with Contribute, still offers Done (which waits for CI) rather than Contribute or Archive.
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0)
})

// ---- Done: archive once CI has passed ----

/** Mocks the CI lookup for a pushed commit; the test chooses what it reports. */
async function mockCi(page: Page, reply: { state: string; runs?: number; failedName?: string }) {
  const s = { calls: 0, reply }
  await page.route('**/api/commits-ci', async (route) => {
    s.calls++
    const shas: string[] = route.request().postDataJSON().shas
    await route.fulfill({ json: Object.fromEntries(shas.map((sha) => [sha, { runs: 1, ...s.reply }])) })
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
  await expect(page.getByText('To get started, add a task to this project')).toBeVisible()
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
  // Let the upload run finish (its summary is the second "Done · …" one) before cancelling and asking again: a slow runner
  // must not let the news of its push arrive after the next prompt. (The app also ignores such late news.)
  await expect(page.getByRole('button', { name: /^▾ Done · / })).toHaveCount(2, { timeout: 20000 })
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Will archive once CI passes')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeEnabled()

  await ask(page, 'one more thing')
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Contribute' })).toBeVisible()
})

test('the new-project wizard offers three ways of being Done, CI passing by default, and the choice can be edited', async ({ page }) => {
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(FIXTURE_URL)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('radio', { name: 'CI has passed' })).toBeChecked({ timeout: 30000 })
  await expect(dialog.getByRole('radio', { name: 'The change has been merged into the target branch' })).not.toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'A pull request has been created' })).not.toBeChecked()
  await dialog.getByRole('radio', { name: 'A pull request has been created' }).check()
  await dialog.getByRole('button', { name: 'Next >' }).click()
  await expect(dialog.getByLabel('Dev server command')).toHaveCount(0) // not a web project
  await dialog.getByRole('button', { name: 'Add project' }).click()
  await expect(dialog).toBeHidden()

  // The choice is saved with the project, shown again in Project settings, and can be changed.
  const settings = await openProjectSettings(page)
  await expect(settings.getByRole('radio', { name: 'A pull request has been created' })).toBeChecked()
  await settings.getByRole('radio', { name: 'The change has been merged into the target branch' }).check()
  await page.keyboard.press('Escape')
  const again = await openProjectSettings(page)
  await expect(again.getByRole('radio', { name: 'The change has been merged into the target branch' })).toBeChecked()
  await again.getByRole('radio', { name: 'CI has passed' }).check()
  await page.keyboard.press('Escape')
  const last = await openProjectSettings(page)
  await expect(last.getByRole('radio', { name: 'CI has passed' })).toBeChecked()
})

test('Done on a project that waits for a pull request archives once one exists', async ({ page }) => {
  await addProject(page, FIXTURE_URL, undefined, '', 'A pull request has been created', /^Commit and push to origin main/)
  const asked: { prUrl: string; shas: string[] }[] = []
  let pr: { url: string; number: number } | null = null
  await page.route('**/api/commits-prs', async (route) => {
    const body = route.request().postDataJSON()
    asked.push(body)
    await route.fulfill({ json: Object.fromEntries(body.shas.map((sha: string) => [sha, pr])) })
  })
  let ciCalls = 0
  await page.route('**/api/commits-ci', async (route) => { ciCalls++; await route.fulfill({ json: {} }) })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()

  await expect(page.getByRole('status').filter({ hasText: 'Will archive once a pull request has been created' })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('waiting for a pull request')
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  expect(asked[0].prUrl).toBe(FIXTURE_URL) // no upstream: the PR would be on origin
  await expect(page.locator('.archived-head')).toHaveCount(0)

  pr = { url: 'https://github.com/o/r/pull/3', number: 3 }
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
  expect(ciCalls).toBe(0) // CI is not consulted in this mode
})

test('a pull request is looked for in the upstream repository when the project has one', async ({ page }) => {
  await addProject(page, FIXTURE_URL, 'https://github.com/up/stream.git', '', 'A pull request has been created', /^Commit and push to origin main/)
  const asked: string[] = []
  await page.route('**/api/commits-prs', async (route) => {
    const body = route.request().postDataJSON()
    asked.push(body.prUrl)
    await route.fulfill({ json: Object.fromEntries(body.shas.map((sha: string) => [sha, null])) })
  })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  expect(asked[0]).toBe('https://github.com/up/stream.git')
})

test('Done on a project that waits for the change to be merged archives once the checkout is in the target branch', async ({ page }) => {
  await addProject(page, FIXTURE_URL, undefined, '', 'The change has been merged into the target branch')
  let merged = false
  await page.route('**/api/repo-state', async (route) => {
    const res = await route.fetch()
    const state = await res.json()
    await route.fulfill({ response: res, json: { ...state, merged } })
  })
  await setUpUploadThatPushes(page)
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()

  await expect(page.getByRole('status')).toContainText('Will archive once the change is in the target branch')
  await expect(page.getByRole('status')).toContainText('to be merged')
  await expect(page.locator('.archived-head')).toHaveCount(0)
  merged = true
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
})

test('the Interface tab switches the language live, translates the dialog, and remembers it', async ({ page }) => {
  const html = page.locator('html')
  await expect(html).toHaveAttribute('lang', 'en')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('combobox', { name: 'Language' }).selectOption('fr')

  await expect(html).toHaveAttribute('lang', 'fr')
  const frDialog = page.getByRole('dialog', { name: 'Paramètres' })
  await expect(frDialog).toBeVisible()
  await expect(frDialog.getByRole('radio', { name: 'Mode sombre' })).toBeVisible()
  await frDialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(frDialog.getByText('Prompt du bouton Téléverser')).toBeVisible()

  await page.reload()
  await expect(html).toHaveAttribute('lang', 'fr')
  await expect(page.getByRole('button', { name: 'Paramètres', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click()
  await frDialog.getByRole('combobox', { name: 'Langue' }).selectOption('en')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
})

test('French also translates the usage meter, New project and the Engage/Upload/Send buttons', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'dirty') // gives the usage meter a reading and enables Upload

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('combobox', { name: 'Language' }).selectOption('fr')
  await page.getByRole('dialog', { name: 'Paramètres' }).getByRole('button', { name: 'Fermer' }).click()

  await expect(page.locator('.usage .five .bars')).toHaveAttribute('title', /Réinitialisation dans 2h.* à \d{1,2}:\d{2}/)
  await expect(page.locator('.usage .five .bars')).not.toHaveAttribute('title', /Resets in/)
  await expect(page.getByRole('button', { name: '+ Ajouter un projet' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approfondir' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Téléverser' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Envoyer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toHaveCount(0)
})

test('German is offered in the language picker and translates the main screen', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'dirty')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('combobox', { name: 'Language' }).selectOption('de')
  const dialog = page.getByRole('dialog', { name: 'Einstellungen' })
  await expect(dialog.getByRole('radio', { name: 'Dunkler Modus' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Schließen' }).click()

  await expect(page.locator('html')).toHaveAttribute('lang', 'de')
  await expect(page.locator('.usage .five .bars')).toHaveAttribute('title', /Zurücksetzung in 2h.* um \d{1,2}:\d{2}/)
  await expect(page.getByRole('button', { name: '+ Projekt hinzufügen' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Vertiefen' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hochladen' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Senden' })).toBeVisible()
})

test('the project dialog\'s Git tab has a target branch for diff calculation, pre-filled by the wizard and remembered', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await expect(dialog.getByRole('tab', { name: 'Git', exact: true })).toHaveAttribute('aria-selected', 'true') // the first tab
  const field = dialog.getByRole('textbox', { name: 'Target branch for diff calculation' })
  await expect(field).toHaveValue('origin/main') // the wizard's default without an upstream
  await expect(field).toHaveAttribute('placeholder', 'upstream/main')
  await field.fill('origin/develop')
  await page.reload()
  await openProjectSettings(page)
  await expect(field).toHaveValue('origin/develop')
})

test('the global Git tab has no target branch (that is per project), and the project dialog has no Interface tab', async ({ page }) => {
  await addProject(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'Git', exact: true }).click()
  await expect(global.getByRole('textbox', { name: 'Target branch for diff calculation' })).toHaveCount(0)
  await global.getByRole('button', { name: 'Close' }).click()
  const dialog = await openProjectSettings(page)
  await expect(dialog.getByRole('tab', { name: 'Interface' })).toHaveCount(0)
})

// A fresh install now starts on Sonnet at medium effort; these tests are about "Default" (Claude's own choice)
const startWithClaudeDefaults = async (page: Page) => {
  await page.evaluate(() => localStorage.setItem('tuska.ai', JSON.stringify({ model: '', effort: '' })))
  await page.reload()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
}

test('the AI tab sets the default model and effort for new tasks, globally or per project, and a task can still change its own', async ({ page }) => {
  await startWithClaudeDefaults(page)
  await addProject(page)
  await newTask(page)
  const model = page.getByTestId('model-select')
  const effort = page.getByTestId('effort-select')
  await expect(model).toHaveValue('')
  await expect(effort).toHaveValue('')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'AI' }).click()
  await global.getByRole('combobox', { name: 'Default model' }).selectOption('sonnet')
  await global.getByRole('combobox', { name: 'Default effort level' }).selectOption('low')
  await global.getByRole('button', { name: 'Close' }).click()
  await expect(model).toHaveValue('sonnet')
  await expect(effort).toHaveValue('low')

  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  await project.getByRole('checkbox', { name: 'Override Model in this project' }).check()
  await project.getByRole('combobox', { name: 'Model for this project' }).selectOption('opus')
  await project.getByRole('button', { name: 'Close' }).click()
  await expect(model).toHaveValue('opus')
  await expect(effort).toHaveValue('low') // not overridden

  await model.selectOption('haiku') // this task only
  await page.getByRole('button', { name: /^Settings for / }).first().click()
  await project.getByRole('tab', { name: 'AI' }).click()
  await project.getByRole('combobox', { name: 'Model for this project' }).selectOption('fable')
  await project.getByRole('button', { name: 'Close' }).click()
  await expect(model).toHaveValue('haiku')
})

test('the "change pending" note only shows while a running request has a model or effort choice waiting for the next one', async ({ page }) => {
  await startWithClaudeDefaults(page)
  await addProject(page)
  await newTask(page)
  const pending = page.getByTestId('choice-pending')
  await ask(page, 'glacial pending check', false)
  await expect(page.getByRole('button', { name: 'Interrupt' })).toBeVisible() // the request is still running
  await expect(pending).toHaveCount(0) // nothing was changed since the request started
  await page.getByTestId('model-select').selectOption('haiku')
  await expect(pending).toBeVisible()
  await page.getByTestId('model-select').selectOption('') // back to what the request is using
  await expect(pending).toHaveCount(0)
  await page.getByTestId('effort-select').selectOption('low')
  await expect(pending).toBeVisible()
})

test('"Default" names the model Claude actually used the last time none was chosen', async ({ page }) => {
  await startWithClaudeDefaults(page)
  await addProject(page)
  await newTask(page)
  await expect(page.getByTestId('model-select').locator('option').first()).toHaveText('Model: Default')
  await expect(page.getByTestId('effort-select').locator('option').first()).toHaveText('Effort: Default')
  await ask(page, 'hello')
  await expect(page.getByTestId('model-select').locator('option').first()).toHaveText('Model: Default (fake-model)')
  await expect(page.getByTestId('effort-select').locator('option').first()).toHaveText('Effort: Default (high)') // from the test server's Claude settings
})

test('each settings dialog permanently points to the other one', async ({ page }) => {
  await addProject(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  for (const tab of ['Interface', 'AI', 'Prompts']) {
    await global.getByRole('tab', { name: tab, exact: true }).click()
    await expect(global.getByTestId('settings-footer')).toHaveText('To configure per-project settings, click the cog next to the project name.')
  }
  await global.getByRole('button', { name: 'Close' }).click()
  const project = await openProjectSettings(page)
  for (const tab of ['Git', 'AI', 'Prompts']) {
    await project.getByRole('tab', { name: tab, exact: true }).click()
    await expect(project.getByTestId('settings-footer')).toHaveText('To configure global defaults, use the cog in the bottom left.')
  }
})

test('a project can use GitHub Copilot instead of Claude Code: new tasks follow it, offer its own model and effort choices, and existing tasks keep their agent', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await expect(page.getByTestId('model-select')).toBeVisible()

  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  const agent = project.getByRole('combobox', { name: 'Coding agent for new tasks in this project' })
  await expect(agent).toHaveValue('claude')
  await expect(agent.locator('option')).toHaveText(['Claude Code', 'OpenAI Codex', 'GitHub Copilot', 'Pi'])
  await project.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await agent.selectOption('copilot')
  await project.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('model-select')).toBeVisible() // the first task keeps Claude Code

  await newTask(page)
  await expect(page.getByTestId('model-select').locator('option')).toHaveText(['Model: Default', 'Model: fake-gpt'])
  await expect(page.getByTestId('effort-select').locator('option')).toHaveText(['Effort: Default', 'Effort: low', 'Effort: high'])

  await taskRow(page, 'Task 1').click()
  await expect(page.getByTestId('model-select')).toBeVisible()

  const again = await openProjectSettings(page)
  await again.getByRole('tab', { name: 'AI' }).click()
  await expect(again.getByRole('combobox', { name: 'Coding agent for new tasks in this project' })).toHaveValue('copilot')
})

test('a project using OpenAI Codex runs its tasks with it, and a later prompt continues the same conversation', async ({ page }) => {
  await addProject(page)
  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  const agent = project.getByRole('combobox', { name: 'Coding agent for new tasks in this project' })
  await expect(agent.locator('option')).toHaveText(['Claude Code', 'OpenAI Codex', 'GitHub Copilot', 'Pi'])
  await project.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await agent.selectOption('codex')
  await project.getByRole('button', { name: 'Close' }).click()

  await newTask(page)
  await expect(page.getByTestId('model-select')).toHaveValue('') // Claude's choice of model does not carry over
  await ask(page, 'hello codex', false)
  await expect(page.getByText('Session was new. The request was: hello codex')).toBeVisible()
  const bash = page.locator('.item.tool').filter({ hasText: 'Bash' })
  await bash.locator('.chip').click()
  await expect(bash).toContainText('$ cat a.txt') // the command itself, not the shell wrapper Codex reports
  await expect(bash).not.toContainText('zsh -lc')
  await expect(bash).toContainText('hello')

  await ask(page, 'and again', false)
  await expect(page.getByText('Session was resumed. The request was: and again')).toBeVisible()
})

test('a project using Pi asks before running a command, shows what it cost in dollars, and continues the same conversation', async ({ page }) => {
  await addProject(page)
  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  await project.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await project.getByRole('combobox', { name: 'Coding agent for new tasks in this project' }).selectOption('pi')
  await project.getByRole('button', { name: 'Close' }).click()

  await newTask(page)
  await expect(page.getByTestId('model-select').locator('option')).toHaveText(['Model: Default', 'Model: fake/fake-model', 'Model: fake/plain'])
  await page.getByTestId('model-select').selectOption('fake/plain') // a model that does not reason
  await expect(page.getByTestId('effort-select')).toBeHidden()
  await page.getByTestId('model-select').selectOption('')
  await ask(page, 'run ls', false)
  await page.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('Session was new. The command was allowed. The request was: run ls')).toBeVisible()
  await expect(page.locator('.item.tool').filter({ hasText: 'Bash' })).toBeVisible()
  await expect(page.locator('.task .cost')).toHaveText('$0.02') // dollars, not a share of Claude's window

  await ask(page, 'run rm', false)
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(page.getByText('Session was resumed. The command was refused. The request was: run rm')).toBeVisible()
})

test('the Git tabs set how often the remote is fetched: globally, and per project (0 = off), remembered after a reload', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'Git', exact: true }).click()
  const all = global.getByRole('spinbutton', { name: 'Fetch from the remote every (minutes) (all projects)' })
  await expect(all).toHaveValue('10')
  await all.fill('0'); await all.blur()
  await expect(all).toHaveValue('0')
  await all.fill('2.5'); await all.blur()
  await expect(all).toHaveValue('0') // not a whole number: ignored
  await all.fill('20'); await all.blur()
  await global.getByRole('button', { name: 'Close' }).click()

  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'Git', exact: true }).click()
  const own = project.getByRole('spinbutton', { name: 'Fetch from the remote every (minutes) for this project' })
  const override = project.getByRole('checkbox', { name: 'Override Fetch from the remote every (minutes) in this project' })
  await expect(own).toBeDisabled()
  await expect(own).toHaveValue('20') // shows the global value until overridden
  await override.check()
  await own.fill('0'); await own.blur()

  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await global.getByRole('tab', { name: 'Git', exact: true }).click()
  await expect(all).toHaveValue('20')
  await global.getByRole('button', { name: 'Close' }).click()
  const again = await openProjectSettings(page)
  await again.getByRole('tab', { name: 'Git', exact: true }).click()
  await expect(override).toBeChecked()
  await expect(own).toHaveValue('0')
})

test('the Engage tab sets the instructions and the starters for every project, and has no per-project version', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'hello')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Engage' }).click()
  // The built-in texts are shown as real, editable text, and they are about architecture; Reset only works once one is changed.
  const instructions = dialog.getByLabel('Engage pane instructions (Engage)')
  await expect(instructions).toHaveValue(/architecture/)
  await expect(dialog.getByTestId('engage-instructions-reset')).toBeDisabled()
  await instructions.fill('Engage custom rules')
  await dialog.getByLabel('Quiz me on these changes (Engage)').fill('my own quiz prompt')
  await expect(dialog.getByLabel('Quiz me on the project (Engage)')).toHaveValue(/how this project works/)
  await expect(dialog.getByTestId('engage-instructions-reset')).toBeEnabled()
  await dialog.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Engage', exact: true }).click()
  const pane = page.getByRole('region', { name: 'Engage' })
  await pane.getByRole('button', { name: 'Quiz me on these changes' }).click()
  await expect(pane).toContainText('You said: my own quiz prompt') // the configured starter text was sent
  await expect(pane).toContainText('Session was new')
  // The instructions reach the agent (the fake reports them when asked).
  await pane.getByRole('textbox', { name: 'Message to Engage' }).fill('which instructions')
  await pane.getByRole('textbox', { name: 'Message to Engage' }).press('Enter')
  await expect(pane).toContainText('Instructions: Engage custom rules')

  // Another starter still sends its built-in text.
  await pane.getByRole('button', { name: 'Finish' }).click()
  await pane.getByRole('button', { name: 'Quiz me on the project' }).click()
  await expect(pane).toContainText('Quiz me on how this project works')

  // Remembered after a restart; blank goes back to the built-in text.
  await page.waitForTimeout(500)
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await dialog.getByRole('tab', { name: 'Engage' }).click()
  await expect(dialog.getByLabel('Quiz me on these changes (Engage)')).toHaveValue('my own quiz prompt')
  await dialog.getByTestId('engage-quiz-change-reset').click()
  await expect(dialog.getByLabel('Quiz me on these changes (Engage)')).not.toHaveValue('my own quiz prompt')

  // Projects have no Engage tab of their own.
  await dialog.getByRole('button', { name: 'Close' }).click()
  const projectDialog = await openProjectSettings(page)
  await expect(projectDialog.getByRole('tab', { name: 'Prompts' })).toBeVisible()
  await expect(projectDialog.getByRole('tab', { name: 'Engage' })).toHaveCount(0)
})

test('the Prompts tab shows the Verification request after the Contribute prompt, as real text that Reset restores', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  const legends = await dialog.locator('legend').allTextContents()
  expect(legends.indexOf('Verification')).toBe(legends.indexOf('Contribute button prompt') + 1)

  const enabled = dialog.getByTestId('verification-enabled')
  const box = dialog.getByLabel('Your own wording for the Verification request')
  const reset = dialog.getByTestId('verification-reset')
  // The built-in wording is real text in an editable box, and there is nothing to reset yet.
  await expect(enabled).toBeChecked()
  await expect(box).toHaveValue(/Only when the final reply to a user prompt followed a substantial piece of work/)
  await expect(box).toBeEditable()
  await expect(reset).toBeDisabled()
  expect(await box.evaluate((el) => getComputedStyle(el).fontFamily)).not.toMatch(/mono|courier/i) // styled like the other boxes

  // Editing enables Reset; Reset restores the built-in text.
  await box.fill('My own Verification wording: use "## Verification".')
  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(box).toHaveValue(/Only when the final reply/)
  await expect(reset).toBeDisabled()

  // Typing the built-in text back by hand counts as the built-in text again.
  const builtIn = await box.inputValue()
  await box.fill('changed')
  await expect(reset).toBeEnabled()
  await box.fill(builtIn)
  await expect(reset).toBeDisabled()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tuska.verification') ?? '{}').text)).toBe('')

  // An emptied box stays empty and editable, and Reset brings the built-in text back.
  await box.fill('')
  await expect(box).toHaveValue('')
  await expect(box).toBeEditable()
  await expect(reset).toBeEnabled()
  await box.pressSequentially('Typed from scratch')
  await expect(box).toHaveValue('Typed from scratch')
  await reset.click()
  await expect(box).toHaveValue(builtIn)

  // Switching the request off disables the box and Reset; switching it on again keeps the wording.
  await box.fill('Kept wording')
  await enabled.uncheck()
  await expect(box).toBeDisabled()
  await expect(reset).toBeDisabled()
  await enabled.check()
  await expect(box).toBeEnabled()
  await expect(box).toHaveValue('Kept wording')

  // The wording is remembered after a restart, and Reset is available for it.
  await page.waitForTimeout(500)
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(box).toHaveValue('Kept wording')
  await expect(reset).toBeEnabled()

  // It is a global setting only: projects have no version of it.
  await dialog.getByRole('button', { name: 'Close' }).click()
  await addProject(page)
  const projectDialog = await openProjectSettings(page)
  await projectDialog.getByRole('tab', { name: 'Prompts' }).click()
  await expect(projectDialog.getByTestId('verification-enabled')).toHaveCount(0)
})

test('the Verification setting decides what the agent is asked for', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  const open = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('tab', { name: 'Prompts' }).click()
    return dialog
  }
  const reportFor = async (n: number) => {
    await ask(page, `which verification ${n}`)
    return page.getByText('Verification request:').last()
  }
  await expect(await reportFor(1)).toContainText('built-in')

  let dialog = await open()
  await dialog.getByLabel('Your own wording for the Verification request').fill('Finish with a "## Verification" section of one line.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(await reportFor(2)).toContainText('custom')

  dialog = await open()
  await dialog.getByTestId('verification-enabled').uncheck()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(await reportFor(3)).toContainText('off')

  dialog = await open()
  await dialog.getByTestId('verification-enabled').check()
  await dialog.getByTestId('verification-reset').click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(await reportFor(4)).toContainText('built-in')
})

test('a project’s dev server command is set in its Tools settings', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  const field = dialog.getByLabel('Dev server command')
  await expect(field).toHaveValue('')
  await field.fill('npm run dev')
  await field.blur()
  await dialog.getByRole('tab', { name: 'Git', exact: true }).click()
  await dialog.getByRole('tab', { name: 'Tools' }).click()
  await expect(field).toHaveValue('npm run dev')
})

test('the Interface tab has a sound-on-finish option that is off by default and remembered', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  const box = dialog.getByRole('checkbox', { name: 'Play a sound when the agent is waiting for me' })
  await expect(box).not.toBeChecked()
  await box.check()
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Play a sound when the agent is waiting for me' })).toBeChecked()
})

test('the contribute presets fill the project\'s Upload prompt, which can then be edited', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await dialog.getByRole('tab', { name: 'Prompts' }).click()
  const upload = dialog.getByLabel('Contribute button prompt for this project')
  await dialog.getByRole('button', { name: 'Use: new branch and PR' }).click()
  await expect(upload).toHaveValue('Commit to an appropriately-named new branch on origin and open a PR to upstream')
  await expect(upload).toBeEnabled()
  await dialog.getByRole('button', { name: 'Use: push to origin main' }).click()
  await expect(upload).toHaveValue('Commit and push to origin main, rebasing if necessary')
})

test('each coding agent has its own model and effort, centrally and per project, and they reach the agent', async ({ page }) => {
  await addProject(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'AI' }).click()
  const shown = global.getByTestId('ai-agent')
  const model = global.getByRole('combobox', { name: 'Default model' })
  const effort = global.getByRole('combobox', { name: 'Default effort level' })
  await expect(shown).toHaveValue('claude')
  await expect(model).toHaveValue('sonnet')
  await shown.selectOption('codex')
  await expect(model.locator('option')).toHaveText(['Default', 'fake-big', 'fake-small']) // not the hidden one
  await expect(model).toHaveValue('')
  await expect(effort.locator('option')).toHaveText(['Default', 'low', 'high', 'ultra'])
  await model.selectOption('fake-small')
  await expect(effort.locator('option')).toHaveText(['Default', 'minimal', 'low'])
  await effort.selectOption('minimal')
  await shown.selectOption('claude')
  await expect(model).toHaveValue('sonnet') // unaffected
  await expect(effort).toHaveValue('medium')
  await global.getByRole('button', { name: 'Close' }).click()

  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  await project.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await project.getByRole('combobox', { name: 'Coding agent for new tasks in this project' }).selectOption('codex')
  await expect(project.getByTestId('ai-agent')).toHaveValue('codex') // follows the agent chosen above
  await expect(project.getByRole('combobox', { name: 'Model for this project' })).toHaveValue('fake-small')
  await project.getByRole('checkbox', { name: 'Override Effort in this project' }).check()
  await project.getByRole('combobox', { name: 'Effort for this project' }).selectOption('low')
  await project.getByRole('button', { name: 'Close' }).click()

  await page.reload() // both were saved
  await newTask(page)
  await expect(page.getByTestId('model-select')).toHaveValue('fake-small')
  await expect(page.getByTestId('effort-select')).toHaveValue('low')
  await ask(page, 'which args', false)
  await expect(page.getByText('model: "fake-small"')).toBeVisible()
  await expect(page.getByText('model_reasoning_effort: "low"')).toBeVisible()
})

test('every coding agent can be given a model and effort at once, centrally and per project, and each is sent only its own', async ({ page }) => {
  await addProject(page)
  const agents = [
    { id: 'claude', model: 'opus', effort: 'high', projectEffort: 'low' },
    { id: 'codex', model: 'fake-big', effort: 'ultra', projectEffort: 'high' },
    { id: 'copilot', model: 'fake-gpt', effort: 'high', projectEffort: 'low' },
    { id: 'pi', model: 'fake/fake-model', effort: 'max', projectEffort: 'off' },
  ]
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const global = page.getByRole('dialog', { name: 'Settings' })
  await global.getByRole('tab', { name: 'AI' }).click()
  const model = global.getByRole('combobox', { name: 'Default model' })
  const effort = global.getByRole('combobox', { name: 'Default effort level' })
  for (const a of agents) {
    await global.getByTestId('ai-agent').selectOption(a.id)
    await model.selectOption(a.model)
    await effort.selectOption(a.effort)
  }
  // Setting the later ones left the earlier ones alone.
  for (const a of agents) {
    await global.getByTestId('ai-agent').selectOption(a.id)
    await expect(model).toHaveValue(a.model)
    await expect(effort).toHaveValue(a.effort)
  }
  await global.getByRole('button', { name: 'Close' }).click()
  await page.reload()

  // A new task on each agent starts with that agent's choice, and it is what the agent receives.
  const reply = {
    claude: (m: string, e: string) => [`Choice: model ${m}, effort ${e}`],
    codex: (m: string, e: string) => [`model: "${m}"`, `model_reasoning_effort: "${e}"`],
    copilot: (m: string, e: string) => [`Copilot was asked for model ${m} at effort ${e}.`],
    pi: (m: string, e: string) => [`--model ${m} --thinking ${e}`],
  }
  const runEach = async (effortOf: (a: (typeof agents)[number]) => string) => {
    for (const a of agents) {
      await newTask(page)
      await page.getByTestId('agent-select').selectOption(a.id)
      await expect(page.getByTestId('model-select')).toHaveValue(a.model)
      await expect(page.getByTestId('effort-select')).toHaveValue(effortOf(a))
      await ask(page, 'which choice, which args', false)
      for (const text of reply[a.id as keyof typeof reply](a.model, effortOf(a))) await expect(page.locator('.chat').getByText(text)).toBeVisible()
    }
  }
  await runEach((a) => a.effort)

  // A project overrides each agent separately too.
  const project = await openProjectSettings(page)
  await project.getByRole('tab', { name: 'AI' }).click()
  for (const a of agents) {
    await project.getByTestId('ai-agent').selectOption(a.id)
    await project.getByRole('checkbox', { name: 'Override Effort in this project' }).check()
    await project.getByRole('combobox', { name: 'Effort for this project' }).selectOption(a.projectEffort)
  }
  for (const a of agents) {
    await project.getByTestId('ai-agent').selectOption(a.id)
    await expect(project.getByRole('combobox', { name: 'Effort for this project' })).toHaveValue(a.projectEffort)
  }
  await project.getByRole('button', { name: 'Close' }).click()
  await runEach((a) => a.projectEffort)
})
