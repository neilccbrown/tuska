import { _electron as electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openProjectSettings } from '../e2e/helpers'
import { scriptBin } from '../scriptBin'
import { git, tmpDir } from '../unit/helpers'

/**
 * A temporary folder with a space and a non-ASCII letter in its name, as many people's home folders have. Resolved,
 * because the temp folder is a symlink on macOS and a short (8.3) name on Windows CI.
 */
export const tempDir = (prefix = 'tuska electron é ') => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))

export interface Launched { app: ElectronApplication; page: Page }

/** Adds a folder to the front of the PATH. Windows spells the variable `Path`, which a plain object does not forgive. */
export function prependPath(env: Record<string, string>, dir: string) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  env[key] = [dir, env[key]].filter(Boolean).join(path.delimiter)
}

/** The environment the app is started with: this one, minus anything that would point it at real things. */
function appEnv(extra: Record<string, string>): Record<string, string> {
  const env = { ...process.env } as Record<string, string>
  delete env.VITE_DEV_SERVER_URL // always the built files, never a dev server
  // Left behind by a Tuska task these tests may be running inside.
  delete env.PORT
  delete env.TUSKA_PORT
  if (env.NODE_OPTIONS) env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--require\s+"?[^"]*port-guard\.cjs"?/g, '').trim()
  for (const name of ['CLAUDE_BIN', 'CODEX_BIN', 'PI_BIN', 'COPILOT_CLI_PATH']) delete env[name]
  // A packaged build sends usage reports by default; anything that is not a URL stops that, so tests are never counted.
  env.TUSKA_TELEMETRY_URL = 'off'
  return Object.assign(env, extra)
}

/**
 * Starts the app with the given user-data folder, so it never touches the developer's real state (only the installer
 * tests, on CI, leave it out and use the real one). Runs the build in this
 * checkout, or the packaged or installed app named by TUSKA_ELECTRON_EXE. TUSKA_ELECTRON_SANDBOX=1 leaves Chromium's
 * sandbox on (Playwright otherwise turns it off), as it is for people who install the app.
 */
export async function launchApp(userData: string | undefined, extra: Record<string, string> = {}, edit?: (env: Record<string, string>) => void): Promise<Launched> {
  const exe = process.env.TUSKA_ELECTRON_EXE
  const env = appEnv(extra)
  edit?.(env)
  const app = await electron.launch({
    ...(exe ? { executablePath: path.resolve(exe) } : {}),
    // TUSKA_ELECTRON_HIDDEN=1 keeps the windows off the screen (source builds only: a packaged app is started as it is).
    args: [...(exe || process.env.TUSKA_ELECTRON_HIDDEN !== '1' ? [] : ['-r', path.resolve('tests/electron/hidden-windows.cjs')]), ...(exe ? [] : ['.']), ...(userData ? [`--user-data-dir=${userData}`] : [])],
    env,
    chromiumSandbox: process.env.TUSKA_ELECTRON_SANDBOX === '1',
  })
  return { app, page: await app.firstWindow() }
}

/** Throwaway folders and app instances for one test, with a fake Claude. Everything is cleared away afterwards. */
export interface World {
  userData: string
  /** For the test's own files. */
  scratch: string
  /** The environment that gives the app the fake Claude and lets it clone from disk. */
  fakeEnv: Record<string, string>
  launch(extra?: Record<string, string>, edit?: (env: Record<string, string>) => void): Promise<Launched>
}

export const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const userData = tempDir()
    const scratch = tempDir()
    const apps: ElectronApplication[] = []
    const fakeEnv = {
      CLAUDE_BIN: scriptBin(path.resolve('tests/fixtures/fake-claude.mjs')),
      CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config'), // never the developer's own
      FAKE_CLAUDE_STATE: path.join(scratch, 'account.json'),
      FAKE_CLAUDE_PID_FILE: path.join(scratch, 'claude.pid'),
      TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
      TUSKA_ALLOW_LOCAL_GIT: '1', // projects are cloned from disk, which the app otherwise refuses
    }
    await use({
      userData,
      scratch,
      fakeEnv,
      async launch(extra = {}, edit) {
        const launched = await launchApp(userData, { ...fakeEnv, ...extra }, edit)
        apps.push(launched.app)
        return launched
      },
    })
    for (const app of apps) await closeApp(app)
    // Windows can hold files open for a moment after the app has gone.
    for (const dir of [userData, scratch]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  },
})

/** Closes the app if it is still there, without letting an "agents are still working" dialog hold it open. */
export async function closeApp(app: ElectronApplication) {
  try {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
    await app.close()
  } catch { /* already gone */ }
}

/** Overrides the (first) project's coding agent in its settings. */
export async function useAgentForProject(page: Page, harness: string) {
  const settings = await openProjectSettings(page)
  await settings.getByRole('tab', { name: 'AI' }).click()
  await settings.getByRole('checkbox', { name: 'Override Coding agent in this project' }).check()
  await settings.getByRole('combobox', { name: 'Coding agent for new tasks in this project' }).selectOption(harness)
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
}

/** A committed repository holding these files (paths use "/"), as a URL the app can clone. */
export function repoWith(files: Record<string, string>, prepare?: (dir: string) => void): string {
  const dir = tmpDir('tuska-repo-')
  git(dir, 'init -q')
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  prepare?.(dir)
  git(dir, 'add -A')
  git(dir, 'commit -qm init')
  return pathToFileURL(dir).href
}

/** Writes a lockfile for the repository's package.json, whose dependencies must all be local `file:` ones. */
export const lockfile = (dir: string) => void execSync('npm install --package-lock-only --offline --no-audit --no-fund --ignore-scripts', { cwd: dir, stdio: 'pipe' })

/** The folder of the (only) task showing, once its clone and setup are done. */
export async function checkoutPath(page: Page): Promise<string> {
  const button = page.getByTestId('copy-path')
  await expect(button).toBeVisible({ timeout: 60_000 })
  // The tooltip helper moves `title` to `data-tip` while the pointer is over an element.
  const path = (await button.getAttribute('title')) ?? (await button.getAttribute('data-tip'))!
  // The task is usable while its dependencies install, so wait for node_modules to be there.
  await expect(page.getByTestId('installing')).toHaveCount(0, { timeout: 120_000 })
  return path
}

export function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export const expectGone = (pid: number) => expect.poll(() => isAlive(pid), { message: `process ${pid} is still running`, timeout: 15_000 }).toBe(false)
