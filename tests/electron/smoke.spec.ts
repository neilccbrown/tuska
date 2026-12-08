import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { addProject, ask, newTask, taskRow } from '../e2e/helpers'
import { makeRepo } from '../unit/helpers'
import { scriptBin } from '../scriptBin'

/** Resolved, because the temp folder is a symlink on macOS and a short (8.3) name on Windows CI. */
const tempDir = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))

/** Starts the app with a throwaway user-data dir, so it never touches the developer's real state. */
async function launch(userData = tempDir('tuska-electron-'), extraEnv: Record<string, string> = {}) {
  const exe = process.env.TUSKA_ELECTRON_EXE
  const env = { ...process.env } as Record<string, string>
  delete env.VITE_DEV_SERVER_URL // always the built files, never a dev server
  // A packaged build sends usage reports by default; anything that is not a URL stops that, so tests are never counted.
  env.TUSKA_TELEMETRY_URL = 'off'
  Object.assign(env, extraEnv)
  const app = await electron.launch({
    ...(exe ? { executablePath: path.resolve(exe), args: [`--user-data-dir=${userData}`] } : { args: ['.', `--user-data-dir=${userData}`] }),
    env,
  })
  return { app, userData }
}

test('the Electron app starts, loads the interface and answers over IPC', async () => {
  const { app, userData } = await launch()
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()) })

    await expect(page).toHaveTitle('Tuska')
    // The Vue app mounted (this fails if the packaged files are missing or the relative asset paths are wrong).
    await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()

    // The preload bridge and the main process's IPC handlers work.
    const info = await page.evaluate(() => (window as unknown as { electronAPI: { getAppInfo(): Promise<{ version: string; electron: string; platform: string }> } }).electronAPI.getAppInfo())
    expect(info.electron).toMatch(/^\d+\./)
    expect(info.platform).toBe(process.platform)
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }
    // Tag builds stamp the version from the tag into the packaged app (package.json stays as is), so CI passes it in.
    expect(info.version).toBe(process.env.TUSKA_EXPECTED_VERSION?.replace(/^v/, '') || pkg.version)

    // The Content-Security-Policy is in force on file:// too: injected script is refused, our own bundle ran fine (above).
    const injected = await page.evaluate(() => {
      const s = document.createElement('script')
      s.textContent = 'window.__injected = true'
      document.body.append(s)
      return !!(window as unknown as { __injected?: boolean }).__injected
    })
    expect(injected).toBe(false)

    // The IPC sender check lets our own page through (above); calls from anywhere else are refused (unit-tested in security.test.ts).
    expect(errors.filter((e) => !/inline script violates the following Content Security Policy/.test(e))).toEqual([])
  } finally {
    await app.close()
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

// Goes through the preload bridge, the IPC handlers and the processes the main process starts (git, and a fake claude):
// the browser tests cannot, as they use the dev server in place of all that.
test('a project can be added and a task run, and both are still there after a restart', async () => {
  test.setTimeout(180_000)
  const userData = tempDir('tuska-electron-')
  const scratch = tempDir('tuska-electron-fake-')
  const origin = makeRepo()
  const env = {
    CLAUDE_BIN: scriptBin(path.resolve('tests/fixtures/fake-claude.mjs')),
    CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config'), // never the developer's own
    FAKE_CLAUDE_STATE: path.join(scratch, 'account.json'),
    TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
    TUSKA_ALLOW_LOCAL_GIT: '1', // the project is cloned from disk, which the app otherwise refuses
  }
  let app: ElectronApplication | undefined
  try {
    ;({ app } = await launch(userData, env))
    let page = await app.firstWindow()
    await addProject(page, pathToFileURL(origin).href)
    await newTask(page)

    // "dirty" makes the agent write a file; "approval" makes it ask first, over the main process's approval server.
    await ask(page, 'dirty approval', false)
    await page.locator('.item.approval').getByRole('button', { name: 'Allow once' }).click()
    await expect(page.getByText('You said: dirty approval')).toBeVisible({ timeout: 30_000 })
    await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
    const written = fs.readdirSync(path.join(userData, 'checkouts'), { recursive: true, encoding: 'utf8' })
    expect(written.filter((f) => path.basename(f) === 'dirty.txt')).toHaveLength(1)

    await app.close()
    app = undefined
    ;({ app } = await launch(userData, env))
    page = await app.firstWindow()
    await expect(taskRow(page, 'Task 1')).toBeVisible()
    await taskRow(page, 'Task 1').click()
    await expect(page.getByText('You said: dirty approval')).toBeVisible()
  } finally {
    await app?.close()
    // Windows can hold files open for a moment after the app has gone.
    for (const dir of [userData, scratch, origin]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})
