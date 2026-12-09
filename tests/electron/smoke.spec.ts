import { expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { addProject, ask, newTask, taskRow } from '../e2e/helpers'
import { closeApp, launchApp, repoWith, tempDir, test } from './helpers'

test('the Electron app starts, loads the interface and answers over IPC', async () => {
  const userData = tempDir()
  const { app, page } = await launchApp(userData)
  try {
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
    await closeApp(app)
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

// Goes through the preload bridge, the IPC handlers and the processes the main process starts (git, and a fake claude):
// the browser tests cannot, as they use the dev server in place of all that.
test('a project can be added and a task run, and both are still there after a restart', async ({ world }) => {
  test.setTimeout(180_000)
  let { app, page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)

  // "dirty" makes the agent write a file; "approval" makes it ask first, over the main process's approval server.
  await ask(page, 'dirty approval', false)
  await page.locator('.item.approval').getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('You said: dirty approval')).toBeVisible({ timeout: 30_000 })
  await expect(taskRow(page, 'Task 1').locator('svg.status')).toHaveClass(/done/)
  const written = fs.readdirSync(path.join(world.userData, 'checkouts'), { recursive: true, encoding: 'utf8' })
  expect(written.filter((f) => path.basename(f) === 'dirty.txt')).toHaveLength(1)

  await app.close()
  ;({ app, page } = await world.launch())
  await expect(taskRow(page, 'Task 1')).toBeVisible()
  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: dirty approval')).toBeVisible()
})
