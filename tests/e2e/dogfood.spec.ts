import { expect, test } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { DATA_DIR, DOGFOOD_ORIGIN, DOGFOOD_REPO, DOGFOOD_RESTART_FILE } from './env'
import { addProject, ask, freshApp, newTask } from './helpers'

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd: string, cmd: string) => execSync(`git ${cmd}`, { cwd, env: GIT_ENV, stdio: 'pipe' }).toString().trim()
const head = (cwd: string) => git(cwd, 'rev-parse HEAD')
const commitOnOrigin = (msg: string) => { fs.writeFileSync(`${DOGFOOD_ORIGIN}/README.md`, `${msg}\n`); git(DOGFOOD_ORIGIN, 'add -A'); git(DOGFOOD_ORIGIN, `commit -qm ${msg}`) }

test.beforeEach(async ({ page, request }) => {
  fs.rmSync(DOGFOOD_RESTART_FILE, { force: true })
  git(DOGFOOD_REPO, 'pull -q --ff-only')
  await freshApp(page, request)
})

test('the Dogfood button pulls the app\'s own repository and asks for a restart', async ({ page }) => {
  commitOnOrigin('v2')
  const before = head(DOGFOOD_REPO)
  expect(head(DOGFOOD_ORIGIN)).not.toBe(before)

  await page.getByRole('button', { name: 'Dogfood' }).click()
  await expect(page.getByRole('status')).toContainText('Updated')
  expect(head(DOGFOOD_REPO)).toBe(head(DOGFOOD_ORIGIN))
  expect(fs.existsSync(DOGFOOD_RESTART_FILE)).toBe(true)
})

test('it still restarts when there is nothing new to pull', async ({ page }) => {
  await page.getByRole('button', { name: 'Dogfood' }).click()
  await expect(page.getByRole('status')).toContainText('Already up to date')
  expect(fs.existsSync(DOGFOOD_RESTART_FILE)).toBe(true)
})

test('a pull that changes dependencies asks the supervisor to reinstall instead of installing under the running app', async ({ page }) => {
  fs.writeFileSync(`${DOGFOOD_ORIGIN}/package.json`, JSON.stringify({ name: 'x', version: '1.0.0', private: true }))
  git(DOGFOOD_ORIGIN, 'add -A'); git(DOGFOOD_ORIGIN, 'commit -qm deps')
  await page.getByRole('button', { name: 'Dogfood' }).click()
  await expect(page.getByRole('status')).toContainText('Updated')
  expect(fs.readFileSync(DOGFOOD_RESTART_FILE, 'utf8')).toBe('install')
  expect(fs.existsSync(`${DOGFOOD_REPO}/node_modules`)).toBe(false)
})

test('a pull that cannot fast-forward shows git\'s error and does not restart', async ({ page }) => {
  commitOnOrigin('upstream-change')
  fs.writeFileSync(`${DOGFOOD_REPO}/README.md`, 'local-change\n') // a local commit that diverges from upstream
  git(DOGFOOD_REPO, 'commit -qam local')
  const mine = head(DOGFOOD_REPO)

  await page.getByRole('button', { name: 'Dogfood' }).click()
  await expect(page.getByRole('status')).toContainText('git pull --ff-only failed')
  expect(head(DOGFOOD_REPO)).toBe(mine)
  expect(fs.existsSync(DOGFOOD_RESTART_FILE)).toBe(false)
  await expect(page.getByRole('button', { name: 'Dogfood' })).toBeEnabled() // can be tried again
  git(DOGFOOD_REPO, 'reset -q --hard origin/HEAD') // leave the fixture clean for the next test
})

test('it warns before restarting while an agent is working, and does nothing if declined', async ({ page }) => {
  await addProject(page)
  await newTask(page)
  await ask(page, 'approval please', false)
  await expect(page.locator('.item.approval .ask')).toContainText('needs your permission') // the agent is alive, paused
  const dialogs: string[] = []
  page.once('dialog', (d) => { dialogs.push(d.message()); void d.dismiss() })
  await page.getByRole('button', { name: 'Dogfood' }).click()
  await expect.poll(() => dialogs.length).toBe(1)
  expect(dialogs[0]).toContain('still working')
  expect(fs.existsSync(DOGFOOD_RESTART_FILE)).toBe(false)
  await page.locator('.item.approval').getByRole('button', { name: 'Deny' }).click() // let the fake agent finish
})

test('the Dogfood button sits at the bottom right of the left pane, level with the settings cog', async ({ page }) => {
  const dog = (await page.getByRole('button', { name: 'Dogfood' }).boundingBox())!
  const cog = (await page.getByRole('button', { name: 'Settings', exact: true }).boundingBox())!
  const side = (await page.locator('.side').boundingBox())!
  expect(Math.abs((dog.y + dog.height / 2) - (cog.y + cog.height / 2))).toBeLessThan(2)
  expect(dog.x).toBeGreaterThan(cog.x)
  expect(side.x + side.width - (dog.x + dog.width)).toBeLessThan(16)
})

test('a reply that misses the cache early is noted in a file for the developer', async ({ page }) => {
  const log = `${DATA_DIR}/cache-anomalies.jsonl`
  fs.rmSync(log, { force: true })
  await addProject(page)
  await newTask(page)
  await ask(page, 'first')
  expect(fs.existsSync(log)).toBe(false)
  await ask(page, 'second [cold-cache]')
  await expect.poll(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')).toContain('"kind":"early-miss"')
  expect(fs.readFileSync(log, 'utf8')).not.toContain('second') // nothing of the conversation
})

test('repeated early misses bring up a banner, which stays across a reload until dismissed', async ({ page }) => {
  const log = `${DATA_DIR}/cache-anomalies.jsonl`
  fs.rmSync(log, { force: true })
  await page.reload() // the page may already have read an earlier test's notes
  try {
    await addProject(page)
    await newTask(page)
    const banner = page.getByTestId('cache-banner')
    for (const n of ['one', 'two', 'three']) await ask(page, `${n} [cold-cache]`)
    await expect(banner).toBeHidden() // the first had nothing to miss, so two so far
    await ask(page, 'four [cold-cache]')
    await expect(banner).toContainText('3 replies in the last 7 days')
    await expect.poll(() => fs.readFileSync(log, 'utf8').trim().split('\n').length).toBe(3)

    await page.reload()
    await expect(banner).toBeVisible()
    // It spans the page, and the panes make room for it rather than being pushed off the bottom.
    expect((await banner.boundingBox())!.width).toBe(page.viewportSize()!.width)
    expect(await page.evaluate(() => document.querySelector('#app > .split')!.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true)

    await banner.getByRole('button', { name: 'Dismiss' }).click()
    await expect(banner).toBeHidden()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Dogfood' })).toBeVisible()
    await expect(banner).toBeHidden()
  } finally {
    fs.rmSync(log, { force: true }) // other tests share the server, and should not see the banner
  }
})
