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

    await expect(page).toHaveTitle('Tuska')
    // The Vue app mounted (this fails if the packaged files are missing or the relative asset paths are wrong).
    await expect(page.getByRole('button', { name: '+ New project' })).toBeVisible()

    // The preload bridge and the main process's IPC handlers work.
    const info = await page.evaluate(() => (window as unknown as { electronAPI: { getAppInfo(): Promise<{ version: string; electron: string; platform: string }> } }).electronAPI.getAppInfo())
    expect(info.electron).toMatch(/^\d+\./)
    expect(info.platform).toBe(process.platform)
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }
    expect(info.version).toBe(pkg.version)

    expect(errors).toEqual([])
  } finally {
    await app.close()
    fs.rmSync(userData, { recursive: true, force: true })
  }
})
