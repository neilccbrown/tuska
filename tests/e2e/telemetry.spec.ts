import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask, openProjectSettings, taskRow } from './helpers'

test.beforeEach(async ({ page, request }) => { await freshApp(page, request) })

const counters = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('tuska.telemetry') ?? 'null'))

async function openTelemetry(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Telemetry' }).click()
  return dialog
}

test('Settings has a Telemetry tab that says what is sent and what is not, and is on by default', async ({ page }) => {
  const dialog = await openTelemetry(page)
  const panel = dialog.getByTestId('telemetry-panel')
  await expect(panel).toContainText('Anonymous usage statistics')
  await expect(panel).toContainText('What is sent')
  await expect(panel).toContainText('What is never sent')
  await expect(panel).toContainText('No name, email address, IP address, user or installation ID')
  await expect(panel).toContainText('how many minutes it lasted')
  await expect(dialog.getByTestId('telemetry-status')).toHaveText('Sharing is on.')
  await expect(dialog.getByTestId('telemetry-toggle')).toHaveText('Opt out of sharing')
})

test('the button opts out and back in, and the choice is remembered', async ({ page }) => {
  const dialog = await openTelemetry(page)
  await dialog.getByTestId('telemetry-toggle').click()
  await expect(dialog.getByTestId('telemetry-status')).toHaveText('Sharing is off: counts are kept on this computer only.')
  await expect(dialog.getByTestId('telemetry-toggle')).toHaveText('Opt back in')

  await page.reload()
  const again = await openTelemetry(page)
  await expect(again.getByTestId('telemetry-status')).toContainText('Sharing is off')

  await again.getByTestId('telemetry-toggle').click()
  await expect(again.getByTestId('telemetry-status')).toHaveText('Sharing is on.')
  await page.reload()
  await expect((await openTelemetry(page)).getByTestId('telemetry-status')).toHaveText('Sharing is on.')
})

test('the project settings dialog has no Telemetry tab: it is not per project', async ({ page }) => {
  await addProject(page)
  const dialog = await openProjectSettings(page)
  await expect(dialog.getByRole('tab', { name: 'Tools' })).toBeVisible()
  await expect(dialog.getByRole('tab', { name: 'Telemetry' })).toHaveCount(0)
})

test('things are counted locally, with or without sharing', async ({ page }) => {
  await addProject(page)
  await expect.poll(async () => (await counters(page))?.features?.project_added).toBe(1)

  const dialog = await openTelemetry(page)
  await dialog.getByTestId('telemetry-toggle').click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: '+ New origin task' }).first().click()
  await expect.poll(async () => (await counters(page))?.tasksCreated).toBe(1)
  expect((await counters(page)).features.project_added).toBe(1)
})

test('when on, a report is sent shortly after launch with only the agreed fields, and its counts are then forgotten', async ({ page }) => {
  const bodies: any[] = []
  await page.route('**/api/telemetry', async (route) => { bodies.push(route.request().postDataJSON()); await route.fulfill({ json: { sent: true } }) })
  await addProject(page)
  await page.reload()
  await expect.poll(() => bodies.length, { timeout: 15000 }).toBeGreaterThan(0)

  const r = bodies[0]
  expect(Object.keys(r).sort()).toEqual(['activeMinutes', 'archived', 'contribute', 'end', 'engage', 'features', 'id', 'lang', 'messagesPerTask', 'projects', 'runs', 'sessions', 'start', 'taskMinutes', 'tasksCreated', 'tasksWebApp', 'theme'])
  expect(r).toMatchObject({ projects: 1, lang: 'en', theme: 'light', features: { project_added: 1 }, tasksCreated: 0, archived: { done: 0, archive: 0 } })
  expect(r.sessions).toBeGreaterThanOrEqual(1)
  expect(JSON.stringify(r)).not.toMatch(/http|github|file:|\/tmp|\/Users/)

  // Accepted, so what was sent is no longer held (this launch's session was in the report).
  await expect.poll(async () => (await counters(page))?.features?.project_added).toBeUndefined()
  expect((await counters(page)).sessions).toBe(0)
})

test('a report the host could not send is kept for next time', async ({ page }) => {
  await page.route('**/api/telemetry', (route) => route.fulfill({ json: { sent: false } }))
  await addProject(page)
  const asked = page.waitForRequest('**/api/telemetry', { timeout: 15000 })
  await page.reload()
  await asked
  await page.waitForTimeout(300)
  expect((await counters(page)).features.project_added).toBe(1)
})

test('when opted out nothing is sent, but the counts keep building up', async ({ page }) => {
  let sent = 0
  await page.route('**/api/telemetry', async (route) => { sent++; await route.fulfill({ json: { sent: true } }) })
  await page.evaluate(() => localStorage.setItem('tuska.telemetry.enabled', 'false'))
  await addProject(page)
  await page.reload()
  await page.waitForTimeout(6000)
  expect(sent).toBe(0)
  expect((await counters(page)).sessions).toBeGreaterThanOrEqual(1)
  expect((await counters(page)).features.project_added).toBe(1)
})

test('opting back in sends what was counted while opted out, straight away', async ({ page }) => {
  const bodies: any[] = []
  await page.route('**/api/telemetry', async (route) => { bodies.push(route.request().postDataJSON()); await route.fulfill({ json: { sent: true } }) })
  await page.evaluate(() => localStorage.setItem('tuska.telemetry.enabled', 'false'))
  await page.reload()
  await page.waitForTimeout(4000)
  expect(bodies).toHaveLength(0)
  const dialog = await openTelemetry(page)
  await dialog.getByTestId('telemetry-toggle').click()
  await expect.poll(() => bodies.length, { timeout: 10000 }).toBe(1)
  expect(bodies[0].sessions).toBeGreaterThanOrEqual(1)
})

// ---- What the counters record ----

test('creating and archiving a task counts it, with how many prompts it had and how long it lasted', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'nothing to see')
  await ask(page, 'still nothing')
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
  const c = await counters(page)
  expect(c).toMatchObject({ tasksCreated: 1, archived: { done: 0, archive: 1 }, messagesPerTask: [2] })
  expect(c.taskMinutes).toHaveLength(1)
  expect(c.taskMinutes[0]).toBeLessThan(5)
  expect(JSON.stringify(c)).not.toContain('nothing to see') // numbers only, never the words
})

test('a task that is left blank and then archived is not counted as archived', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await taskRow(page, 'Task 1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(page.locator('.task')).toHaveCount(0)
  expect(await counters(page)).toMatchObject({ tasksCreated: 1, archived: { done: 0, archive: 0 }, messagesPerTask: [], taskMinutes: [] })
})

test('Contribute then Done counts as finished with Done, not as archived directly', async ({ page }) => {
  await addProject(page)
  await page.route('**/api/commits-ci', (route) => route.fulfill({ json: Object.fromEntries((route.request().postDataJSON().shas as string[]).map((sha) => [sha, { runs: 0, state: 'none' }])) }))
  await page.evaluate(() => {
    localStorage.setItem('tuska.ci-timing', JSON.stringify({ pollMs: 300, noCiGraceMs: 0 }))
    localStorage.setItem('tuska.prompts', JSON.stringify({ upload: 'push it' }))
  })
  await page.reload()
  await newTask(page)
  await ask(page, 'dirty')
  await page.getByRole('button', { name: 'Contribute' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.archived-head')).toContainText('Archived (1)')
  expect(await counters(page)).toMatchObject({ contribute: 1, archived: { done: 1, archive: 0 }, messagesPerTask: [2] })
})

test('Engage conversations and the messages sent in them are counted', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'hello')
  await page.getByRole('button', { name: 'Engage', exact: true }).click()
  const pane = page.getByRole('region', { name: 'Engage' })
  await pane.getByRole('button', { name: 'Justify it to a senior' }).click()
  await expect(pane).toContainText('Session was new')
  await pane.getByRole('textbox', { name: 'Message to Engage' }).fill('my answer')
  await pane.getByRole('textbox', { name: 'Message to Engage' }).press('Enter')
  await expect(pane).toContainText('You said: my answer')
  expect((await counters(page)).engage).toEqual({ sessions: 1, messages: 2 })
})
