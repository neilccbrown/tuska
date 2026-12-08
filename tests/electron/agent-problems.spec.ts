import { expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask, openProjectSettings } from '../e2e/helpers'
import { scriptBin } from '../scriptBin'
import { prependPath, repoWith, test, type World } from './helpers'

// What a person meets when an agent is not there, is not signed in, or is refused. The browser tests fake the answer to
// "is it there?"; here the real app looks for it and starts it.

const mac = process.platform === 'darwin'
const AGENTS = ['claude', 'codex', 'pi', 'copilot']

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

async function useAgentForProject(page: Page, harness: string) {
  const settings = await openProjectSettings(page)
  await settings.getByRole('tab', { name: 'AI' }).click()
  await settings.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await settings.getByRole('combobox', { name: 'Coding agent for new tasks in this project' }).selectOption(harness)
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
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
  test.skip(mac, 'it would open Terminal itself, which cannot be stood in for')
  const flag = path.join(world.scratch, 'signed-out')
  fs.writeFileSync(flag, '')
  // Somewhere with a space in its path, to be sure the terminal is given it whole.
  const fake = scriptBin(path.resolve('tests/fixtures/fake-claude.mjs'))
  const claude = path.join(world.scratch, path.basename(fake))
  if (process.platform === 'win32') fs.copyFileSync(fake, claude)
  else fs.symlinkSync(fake, claude)
  const bin = path.join(world.scratch, 'bin')
  fs.mkdirSync(bin)
  if (process.platform === 'linux') fs.writeFileSync(path.join(bin, 'x-terminal-emulator'), '#!/bin/sh\nshift # -e\nexec "$@"\n', { mode: 0o755 })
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
