import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Starts the app with a throwaway user-data dir, so it never touches the developer's real state. */
async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-electron-'))
  const exe = process.env.TUSKA_ELECTRON_EXE
  const env = { ...process.env } as Record<string, string>
  delete env.VITE_DEV_SERVER_URL // always the built files, never a dev server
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
