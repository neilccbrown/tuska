import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, newTask } from '../e2e/helpers'
import { prependPath, repoWith, test, type World } from './helpers'

// The user's own `gh` (and `git`) misbehaving: signed out, failing, printing rubbish, hanging. The app asks for CI runs and
// issues through it and falls back to an unauthenticated request; every way it goes wrong must end as a readable error,
// never a hang or a crash. A stand-in `gh` is put first on the PATH, and the app's `fetch` is replaced so that nothing
// reaches the real GitHub.

test.skip(process.platform === 'win32', 'the stand-in gh is a shell script')

const CI_URL = 'https://github.com/example/widgets'
const runs = { total_count: 1, workflow_runs: [{ id: 1, name: 'CI', display_title: 'Fix', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: 'a'.repeat(40), event: 'push', html_url: 'https://github.com/example/widgets/actions/runs/1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:01:00Z', run_number: 1, actor: { login: 'someone' } }] }

/** Launches the app with a `gh` whose body is `script` first on the PATH, and a `fetch` that answers with `status`/`body`. */
async function launchWithGh(world: World, script: string, fetchAnswer: { status: number; body: unknown } = { status: 500, body: { message: 'server error' } }) {
  const bin = path.join(world.scratch, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const launched = await world.launch({}, (env) => prependPath(env, bin))
  await launched.app.evaluate((_e, a) => {
    const g = globalThis as unknown as { fetch: unknown; fetched: string[] }
    g.fetched = []
    g.fetch = async (url: string) => { g.fetched.push(String(url)); return new Response(JSON.stringify(a.body), { status: a.status }) }
  }, fetchAnswer)
  return launched
}

const call = (page: Page, name: string, req: unknown): Promise<{ ok: true; value: any } | { ok: false; error: string }> =>
  page.evaluate(({ name, req }) => (window as any).electronAPI[name](req).then((value: unknown) => ({ ok: true, value }), (e: Error) => ({ ok: false, error: String(e?.message ?? e) })), { name, req })
/** What was asked of the (stubbed) network about the test repository; the app's own update check also goes through it. */
const fetched = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { fetched: string[] }).fetched.filter((u) => !/releases\/latest/.test(u)))

/** What the app asked of the stand-in `gh` when its script logs `$*`, leaving out the sign-in probe the Copilot check makes at startup. */
const ghCalls = (world: World) => {
  const f = path.join(world.scratch, 'bin', 'gh.ran')
  return (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n') : []).filter((l) => l && !/^auth token\b/.test(l))
}

test('a working gh is used, and the result is marked as signed in', async ({ world }) => {
  const { page, app } = await launchWithGh(world, `cat <<'EOF'\n${JSON.stringify(runs)}\nEOF`)
  const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
  expect(r).toMatchObject({ ok: true, value: { project: 'example/widgets', authenticated: true } })
  expect((r as any).value.runs).toHaveLength(1)
  expect(await fetched(app)).toEqual([]) // never needed the network
})

test('a gh that fails falls back to a plain request, and a failure of that too is explained, naming gh', async ({ world }) => {
  const { page, app } = await launchWithGh(world, 'echo "boom: something broke" >&2; exit 1', { status: 403, body: { message: 'API rate limit exceeded' } })
  const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
  expect(r.ok).toBe(false)
  expect((r as any).error).toMatch(/API rate limit exceeded/)
  expect((r as any).error).toMatch(/not using your GitHub login: `gh` failed: boom: something broke/)
  expect((await fetched(app)).length).toBe(1)
})

test('a signed-out gh says how to sign in', async ({ world }) => {
  const { page } = await launchWithGh(world, 'echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4')
  const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
  expect(r.ok).toBe(false)
  expect((r as any).error).toContain('run `gh auth login`')
})

test.describe('answers that are not what was asked for', () => {
  for (const [name, script] of [
    ['not JSON at all', 'echo "<html>proxy login page</html>"'],
    ['nothing at all', 'true'],
    ['an empty object', "echo '{}'"],
    ['the wrong kind of value', 'echo \'{"workflow_runs": "nope"}\''],
    ['JSON null', 'echo null'],
    ['a truncated document', 'printf \'{"workflow_runs": [{"id": 1,\''],
  ] as const) {
    test(`gh printing ${name} is an error, not a crash`, async ({ world }) => {
      const { page, app } = await launchWithGh(world, script, { status: 200, body: { unexpected: true } })
      const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
      expect(r.ok).toBe(false)
      expect((r as any).error).toMatch(/Unexpected response from GitHub|failed|not using/)
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
      expect(await call(page, 'listCiRuns', { ciUrl: CI_URL })).toBeTruthy() // and still answers
    })
  }
})

test('a gh that hangs is given up on, and the plain request is tried', async ({ world }) => {
  test.setTimeout(120_000)
  const { page, app } = await launchWithGh(world, 'sleep 120', { status: 200, body: runs })
  const started = Date.now()
  const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
  expect(Date.now() - started).toBeLessThan(60_000)
  // The plain request worked, so the user still gets their runs, just without their login.
  expect(r).toMatchObject({ ok: true, value: { authenticated: false } })
  expect((await fetched(app)).length).toBe(1)
})

test('a gh that fills its output with megabytes of rubbish does not take the app down', async ({ world }) => {
  const { page, app } = await launchWithGh(world, 'yes "garbage garbage garbage garbage" | head -c 80000000', { status: 200, body: runs })
  const r = await call(page, 'listCiRuns', { ciUrl: CI_URL })
  expect(r.ok === true || r.ok === false).toBe(true)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test.describe('requests the interface should never make are refused before anything runs', () => {
  for (const [name, req] of [
    ['no repository', {}],
    ['an empty one', { ciUrl: '  ' }],
    ['not a string', { ciUrl: 5 }],
    ['page 0', { ciUrl: CI_URL, page: 0 }],
    ['page 101', { ciUrl: CI_URL, page: 101 }],
    ['a fractional page', { ciUrl: CI_URL, page: 1.5 }],
    ['a page that is a string', { ciUrl: CI_URL, page: '2' }],
    ['null', null],
  ] as const) {
    test(`${name}`, async ({ world }) => {
      const { page, app } = await launchWithGh(world, 'echo "$*" >> "$0.ran"')
      const r = await call(page, 'listCiRuns', req)
      expect(r.ok).toBe(false)
      expect(ghCalls(world)).toEqual([])
      expect(await fetched(app)).toEqual([])
    })
  }

  test('a repository address that tries to reach somewhere else in the API is not a GitHub repository', async ({ world }) => {
    const { page, app } = await launchWithGh(world, 'echo "$*" >> "$0.ran"')
    for (const ciUrl of ['https://github.com/../../user', 'https://github.com/a/b/../../../admin', 'https://evil.example/github.com/a/b', 'https://github.com/a b/c', "https://github.com/a/b';rm -rf ~;'"]) {
      const r = await call(page, 'listCiRuns', { ciUrl })
      expect(r.ok, ciUrl).toBe(false)
    }
    expect(ghCalls(world)).toEqual([])
    // A host that is not GitHub is asked once whether it is a GitLab (an anonymous GET of its /api/v4/version, see detect.ts),
    // so that is all that may leave the app: nothing reaches GitHub's API, and nothing goes anywhere but the address's own host.
    expect((await fetched(app)).filter((u) => u !== 'https://evil.example/api/v4/version')).toEqual([])
  })
})

// ---- git itself ----

/** A `git` that fails (as with no network or no access) for as long as `down` exists, and is the real one after. */
function flakyGit(world: World) {
  const real = fs.realpathSync(execSync('command -v git', { shell: '/bin/sh' }).toString().trim())
  const bin = path.join(world.scratch, 'gitbin')
  const down = path.join(world.scratch, 'git-down')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(down, '')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ -e '${down}' ]; then echo "fatal: unable to access 'https://example.invalid/': Could not resolve host: example.invalid" >&2; exit 128; fi\nexec '${real}' "$@"\n`, { mode: 0o755 })
  return { bin, down }
}

test('a clone that fails because git cannot reach the server says why, and works when it can', async ({ world }) => {
  test.setTimeout(120_000)
  const { bin, down } = flakyGit(world)
  const { page } = await world.launch({}, (env) => prependPath(env, bin))
  const origin = repoWith({ 'README.md': 'hello\n' })
  await page.getByRole('button', { name: '+ Add project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Origin repository URL').fill(origin)
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog).toContainText(/Could not resolve host|unable to access|git/i, { timeout: 30_000 })
  await expect(dialog.getByRole('button', { name: 'Next >' })).toHaveCount(0)

  fs.rmSync(down) // the network is back
  await dialog.getByRole('button', { name: 'Clone >' }).click()
  await expect(dialog.getByRole('button', { name: 'Next >' })).toBeVisible({ timeout: 30_000 })
})

test('a task whose git fails while it is being set up is reported as failed, not left "starting" for ever', async ({ world }) => {
  test.setTimeout(180_000)
  const { bin, down } = flakyGit(world)
  const { page } = await world.launch({}, (env) => prependPath(env, bin))
  fs.rmSync(down) // the project can be added...
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  fs.writeFileSync(down, '') // ...and then git stops working before the task needs its checkout
  await newTask(page)
  // The task is marked as failed and says so; (git's own words are not shown there, which is worth knowing).
  await expect(page.getByRole('button', { name: 'Error Task 1' })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByText('clone failed')).toBeVisible()
  expect(await page.evaluate(() => document.body.innerText.includes('Add project'))).toBe(true)
})
