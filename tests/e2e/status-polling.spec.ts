import { expect, test, type Page } from '@playwright/test'
import { addProject, ask, freshApp, newTask } from './helpers'
import { FIXTURE_URL } from './env'

/** Counts calls to the (mocked) GitHub status endpoint and lets the test choose what it reports. */
async function mockStats(page: Page) {
  const state = { calls: 0, numbered: false, reply: { issues: 4, ciQueued: 0, ciRunning: 0, errors: {}, authenticated: true } as any }
  await page.route('**/api/repo-stats', async (route) => {
    // A check asks twice when there is an upstream (origin's issues and CI, then upstream's CI alone): count checks.
    if ((route.request().postDataJSON() as { issuesUrl?: string }).issuesUrl) state.calls++
    // Numbered, each check reports a different count of issues, so that a test can tell when the page has taken one in.
    await route.fulfill({ json: state.numbered ? { ...state.reply, issues: 100 + state.calls } : state.reply })
  })
  return state
}

// The origin is a local fixture repo (so tasks can really clone it); the upstream is a GitHub URL so that the
// project has a status line, whose backend call is mocked above.
const UPSTREAM = 'https://github.com/up/stream.git'

test('a push by the agent triggers an immediate CI check; ordinary runs do not', async ({ page, request }) => {
  const stats = await mockStats(page)
  await freshApp(page, request)
  await addProject(page, FIXTURE_URL, UPSTREAM)
  await expect.poll(() => stats.calls).toBe(1)
  await newTask(page)

  await ask(page, 'look around') // changes nothing on the remote
  await page.waitForTimeout(1500)
  expect(stats.calls).toBe(1)

  await ask(page, 'just commit it') // commits locally, does not push
  await page.waitForTimeout(1500)
  expect(stats.calls).toBe(1)

  await ask(page, 'please push it') // really pushes a branch to the fixture origin
  await expect.poll(() => stats.calls, { timeout: 5000 }).toBeGreaterThan(1) // far sooner than the 5-minute idle rate
})

test('checks rarely when idle, often while a CI run is live, and rarely again afterwards', async ({ page, request }) => {
  await page.clock.install()
  const stats = await mockStats(page)
  await freshApp(page, request)
  await addProject(page, FIXTURE_URL, UPSTREAM)
  await expect(page.locator('.status')).toContainText('4 open issues')
  const base = stats.calls
  stats.numbered = true
  // Moves the clock and waits for the check it should cause. The page schedules the next check only once it has taken in the
  // answer to this one, so wait for that (the number of issues it shows) before moving the clock again: time moved earlier
  // would pass before there was a timer for it to fire.
  const jump = async (time: string, expected: number) => {
    await page.clock.fastForward(time)
    await expect.poll(() => stats.calls).toBe(expected)
    await expect(page.locator('.status')).toContainText(`${100 + expected} open issues`)
  }

  // Idle: nothing happens for a while (30s would be the "live" rate).
  await page.clock.fastForward('01:00')
  await page.waitForTimeout(300)
  expect(stats.calls).toBe(base)
  await jump('04:30', base + 1) // the slow, 5-minute check

  // A run starts: now every 30 seconds.
  stats.reply = { ...stats.reply, ciRunning: 1 }
  await jump('05:01', base + 2) // the next slow check notices it...
  await expect(page.locator('.status')).toContainText('CI: 1 running')
  await jump('00:31', base + 3)
  await jump('00:31', base + 4)

  // It finishes: the next check sees idle, and polling slows down again.
  stats.reply = { ...stats.reply, ciRunning: 0 }
  await jump('00:31', base + 5)
  await expect(page.locator('.status')).toContainText('CI idle')
  await page.clock.fastForward('01:00')
  await page.waitForTimeout(300)
  expect(stats.calls).toBe(base + 5)
})

test('the status line follows what the checks find', async ({ page, request }) => {
  const stats = await mockStats(page)
  stats.reply = { ...stats.reply, ciQueued: 2, ciRunning: 1 }
  await freshApp(page, request)
  await addProject(page, FIXTURE_URL, UPSTREAM)
  await expect(page.locator('.status')).toContainText('CI: 1+2 running')
  await expect(page.locator('.status .busy').first()).toBeVisible() // highlighted while something is live (one per CI source, with an upstream)
})
