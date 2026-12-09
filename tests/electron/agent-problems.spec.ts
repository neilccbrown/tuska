import { expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask } from '../e2e/helpers'
import { scriptBin } from '../scriptBin'
import { prependPath, repoWith, test, useAgentForProject, type World } from './helpers'

// What a person meets when an agent is not there, is not signed in, or is refused. The browser tests fake the answer to
// "is it there?"; here the real app looks for it and starts it.

const mac = process.platform === 'darwin'
const AGENTS = ['claude', 'codex', 'pi', 'copilot']
const TERMINALS = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm']

const checkAgent = (page: Page, harness: string) =>
  page.evaluate((h) => (window as unknown as { electronAPI: { checkAgent(h: string): Promise<unknown> } }).electronAPI.checkAgent(h), harness)

const holdsAnAgent = (dir: string) => AGENTS.some((a) => ['', '.exe', '.cmd', '.bat'].some((ext) => fs.existsSync(path.join(dir, a + ext))))

/** Gives the app an empty home folder and a PATH with no agents on it, as on a machine that has never had one. */
function withoutAgents(world: World) {
  return (env: Record<string, string>) => {
    const home = path.join(world.scratch, 'home')
    fs.mkdirSync(home, { recursive: true })
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') })
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') env[key] = env[key].split(path.delimiter).filter((d) => d && !holdsAnAgent(d)).join(path.delimiter)
      if (/^(GH_|GITHUB_|COPILOT_)/i.test(key)) delete env[key]
    }
    delete env.CLAUDE_BIN
  }
}

test('with no agent installed anywhere, the app says so at the start and when a prompt is sent', async ({ world }) => {
  // The app also looks in these two whatever the PATH says.
  test.skip(['/opt/homebrew/bin', '/usr/local/bin'].some(holdsAnAgent), 'an agent is installed where the app always looks')
  // macOS may put up a keychain dialog for an app with an unfamiliar home folder, so only on a CI runner.
  test.skip(mac && !process.env.CI, 'changes the home folder')
  test.setTimeout(180_000)
  const { page } = await world.launch({}, withoutAgents(world))

  await expect(page.getByTestId('agent-status')).toContainText('No AI client detected.')
  await expect(page.getByTestId('agent-problem-claude')).toContainText('Claude Code was not found')
  for (const harness of ['claude', 'codex', 'pi']) expect(await checkAgent(page, harness), harness).toEqual({ ok: false, problem: 'missing' })
  // A development checkout carries a Copilot runtime for the SDK to fall back on; the packaged app must not.
  if (process.env.TUSKA_ELECTRON_EXE) expect(await checkAgent(page, 'copilot')).toEqual({ ok: false, problem: 'missing' })

  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'anyone there', false)
  await expect(page.getByText(/Tuska could not find the .*command/)).toBeVisible({ timeout: 30_000 })

  await useAgentForProject(page, 'codex')
  await expect(page.getByTestId('agent-problem-codex')).toContainText('Codex CLI was not found')
  await newTask(page)
  await ask(page, 'anyone else', false)
  await expect(page.locator('.item').filter({ hasText: /could not find.*Codex/i })).toBeVisible({ timeout: 30_000 })
})

const OTHER_AGENTS: Record<string, () => Record<string, string>> = {
  copilot: () => ({ COPILOT_CLI_PATH: path.resolve('tests/fixtures/fake-copilot.js') }),
  codex: () => ({ CODEX_BIN: scriptBin(path.resolve('tests/fixtures/fake-codex.mjs')) }),
  pi: () => ({ PI_BIN: scriptBin(path.resolve('tests/fixtures/fake-pi.mjs')) }),
}

for (const present of [['copilot'], ['codex'], ['pi'], ['codex', 'pi'], ['copilot', 'codex', 'pi']]) {
  test(`with only ${present.join(' and ')} installed, the app does not complain that Claude is missing`, async ({ world }) => {
    test.skip(['/opt/homebrew/bin', '/usr/local/bin'].some(holdsAnAgent), 'an agent is installed where the app always looks')
    test.skip(mac && !process.env.CI, 'changes the home folder')
    test.setTimeout(120_000)
    const clean = withoutAgents(world)
    const { page } = await world.launch({}, (env) => { clean(env); for (const h of present) Object.assign(env, OTHER_AGENTS[h]()) })

    expect(await checkAgent(page, 'claude')).toEqual({ ok: false, problem: 'missing' })
    for (const h of present) expect(await checkAgent(page, h), h).toMatchObject({ ok: true })
    // Claude's missing note stays hidden while another agent works, on the blank start screen and after a project is added.
    await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await useAgentForProject(page, present[0])
    await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
  })
}

test('a CLAUDE_BIN that points at nothing is reported as not installed', async ({ world }) => {
  const { page } = await world.launch({ CLAUDE_BIN: path.join(world.scratch, 'no such claude') })
  await expect(page.getByTestId('agent-status')).toContainText('No AI client detected.')
  expect(await checkAgent(page, 'claude')).toEqual({ ok: false, problem: 'missing' })
})

test('a signed-out Claude Code is reported, a prompt explains why it failed, and it works once signed in', async ({ world }) => {
  test.setTimeout(180_000)
  const flag = path.join(world.scratch, 'signed-out')
  fs.writeFileSync(flag, '')
  const { page } = await world.launch({ FAKE_CLAUDE_SIGNED_OUT: flag })
  await expect(page.getByTestId('agent-status')).toContainText('not signed in')

  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'first try', false)
  await expect(page.getByText(/Claude Code is not signed in\. Run/)).toBeVisible({ timeout: 30_000 })

  fs.rmSync(flag) // signed in, somewhere outside the app
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
  await ask(page, 'second try')
})

test('the Sign in button opens a terminal that runs `claude auth login`', async ({ world }) => {
  const flag = path.join(world.scratch, 'signed-out')
  fs.writeFileSync(flag, '')
  // Somewhere with a space in its path, to be sure the terminal is given it whole.
  const fake = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))
  const claude = path.join(world.scratch, path.basename(fake))
  if (process.platform === 'win32') fs.copyFileSync(fake, claude)
  else fs.symlinkSync(fake, claude)
  const bin = path.join(world.scratch, 'bin')
  fs.mkdirSync(bin)
  // Stand-ins for the terminal, which run what they are given. Windows uses its own console.
  if (process.platform === 'linux') fs.writeFileSync(path.join(bin, 'x-terminal-emulator'), '#!/bin/sh\nshift # -e\nexec "$@"\n', { mode: 0o755 })
  // macOS: `open -a Terminal <script>`.
  if (mac) fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\n[ "$1 $2" = "-a Terminal" ] && exec /bin/sh "$3"\n', { mode: 0o755 })
  const { page } = await world.launch({ CLAUDE_BIN: claude, FAKE_CLAUDE_SIGNED_OUT: flag }, (env) => prependPath(env, bin))
  try {
    await page.getByTestId('agent-status').getByRole('button', { name: 'Sign in (opens a terminal)' }).click()
    await expect.poll(() => fs.existsSync(flag), { timeout: 30_000 }).toBe(false)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByTestId('agent-status')).toContainText('signed in.')
    await expect(page.getByTestId('agent-problem-claude')).toHaveCount(0)
  } finally {
    // Windows leaves the console window open for the user to read, so close it.
    if (process.platform === 'win32') {
      execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(world.scratch)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`])
    }
  }
})

/** A folder to use as the whole PATH: everything that is on it now except the terminals. */
function pathWithoutTerminals(world: World, current: string): string {
  const only = path.join(world.scratch, 'no-terminals')
  fs.mkdirSync(only)
  for (const dir of current.split(path.delimiter)) {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (TERMINALS.includes(name)) continue
      try { fs.symlinkSync(path.join(dir, name), path.join(only, name)) } catch { /* an earlier folder had it */ }
    }
  }
  return only
}

test('on Linux with no terminal to open, the Sign in button says so', async ({ world }) => {
  test.skip(process.platform !== 'linux', 'macOS and Windows always have their own terminal')
  const flag = path.join(world.scratch, 'signed-out')
  fs.writeFileSync(flag, '')
  const { page } = await world.launch({ FAKE_CLAUDE_SIGNED_OUT: flag }, (env) => { env.PATH = pathWithoutTerminals(world, env.PATH) })
  const status = page.getByTestId('agent-status')
  await status.getByRole('button', { name: 'Sign in (opens a terminal)' }).click()
  await expect(status).toContainText(/Could not open a terminal.*No terminal found/)
})

test('a sign-in that expires during a run is explained, and the conversation carries on after signing in again', async ({ world }) => {
  test.setTimeout(180_000)
  const flag = path.join(world.scratch, 'signed-out') // not there yet: signed in
  const { page } = await world.launch({ FAKE_CLAUDE_SIGNED_OUT: flag })
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'all well')

  await ask(page, 'expire-midway', false)
  await expect(page.getByText(/Claude Code is not signed in\. Run/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('You said: all well')).toBeVisible() // the earlier turn is still there
  const warning = page.getByTestId('agent-problem-claude')
  await expect(warning.getByRole('button', { name: 'Sign in (opens a terminal)' })).toBeVisible()

  fs.rmSync(flag)
  await ask(page, 'back again')
  await expect(page.getByText('Session was resumed.')).toBeVisible()
  await expect(warning).toHaveCount(0)
})

test('a signed-out Codex and a pi with no model are reported, and a Codex prompt shows why it failed', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await world.launch({
    CODEX_BIN: scriptBin(path.resolve('tests/fixtures/fake-codex.mjs')),
    CODEX_FAKE_LOGGED_OUT: '1',
    PI_BIN: scriptBin(path.resolve('tests/fixtures/fake-pi.mjs')),
    PI_FAKE_MODE: 'no-models',
  })
  expect(await checkAgent(page, 'codex')).toEqual({ ok: false, problem: 'signed-out' })
  expect(await checkAgent(page, 'pi')).toEqual({ ok: false, problem: 'signed-out' })

  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await useAgentForProject(page, 'codex')
  await expect(page.getByTestId('agent-problem-codex')).toContainText('Codex is not signed in')
  await newTask(page)
  await ask(page, 'signed-out', false) // the fake's word for failing as a signed-out run does
  await expect(page.locator('.item').filter({ hasText: 'Not logged in' }).first()).toBeVisible({ timeout: 30_000 })
})

test('a prompt for a signed-out Copilot says to sign in', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await world.launch({ COPILOT_CLI_PATH: path.resolve('tests/fixtures/fake-copilot.js'), COPILOT_FAKE_SIGNED_OUT: '1' })
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await useAgentForProject(page, 'copilot')
  await expect(page.getByTestId('agent-problem-copilot')).toContainText('Copilot is not signed in')
  await newTask(page)
  await ask(page, 'anyone signed in', false)
  await expect(page.locator('.item').filter({ hasText: 'GitHub Copilot is not signed in. Fake Copilot has nobody signed in.' })).toBeVisible({ timeout: 30_000 })
})

test('a denied action is not run, and the transcript says it was refused', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'approval please', false)
  await page.locator('.item.approval').getByRole('button', { name: 'Deny' }).click()
  await expect(page.getByText('You said: approval please')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.item.summary .title')).toContainText('1 denied')
  await expect(page.getByText('deployed OK')).toHaveCount(0)
})
