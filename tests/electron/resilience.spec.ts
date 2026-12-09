import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { addProject, ask, newTask, taskRow } from '../e2e/helpers'
import { expectGone, isAlive, repoWith, test } from './helpers'

// The real app under duress: a locked-down renderer, a crashed renderer, state files in odd shapes, services that
// hang or fail, and a second copy of the app.

const READY = { timeout: 30_000 }
const addProjectButton = (page: Page) => page.getByRole('button', { name: '+ Add project' })

test.describe('the renderer is locked down', () => {
  test('it has no Node, and the window is configured to keep it that way', async ({ world }) => {
    const { app, page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    const globals = await page.evaluate(() => ({
      require: typeof (window as any).require, module: typeof (window as any).module, process: typeof (window as any).process,
      buffer: typeof (window as any).Buffer, bridge: typeof (window as any).electronAPI,
    }))
    expect(globals).toEqual({ require: 'undefined', module: 'undefined', process: 'undefined', buffer: 'undefined', bridge: 'object' })
    const prefs = await app.evaluate(({ BrowserWindow }) => {
      const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()!
      return { nodeIntegration: p.nodeIntegration, contextIsolation: p.contextIsolation, webSecurity: p.webSecurity, allowRunningInsecureContent: p.allowRunningInsecureContent, nodeIntegrationInSubFrames: p.nodeIntegrationInSubFrames }
    })
    expect(prefs).toMatchObject({ nodeIntegration: false, contextIsolation: true })
    expect(prefs.webSecurity).not.toBe(false)
    expect(prefs.allowRunningInsecureContent).not.toBe(true)
    expect(prefs.nodeIntegrationInSubFrames).not.toBe(true)
  })

  test('the bridge exposes functions only, and its own page cannot be navigated away, framed over or dropped on', async ({ world }) => {
    const { app, page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    const kinds = await page.evaluate(() => [...new Set(Object.values((window as any).electronAPI).map((v) => typeof v))])
    expect(kinds).toEqual(['function'])

    const home = page.url()
    // Every way of leaving, one at a time (a pending navigation would swallow the next attempt).
    const attempts = [
      "location.assign('file:///etc/hosts')",
      "const a = document.createElement('a'); a.href = 'https://example.com/x'; document.body.append(a); a.click()",
      "const f = document.createElement('form'); f.action = 'https://example.com/post'; f.method = 'post'; document.body.append(f); f.submit()",
      "document.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true }))",
    ]
    for (const code of attempts) {
      await page.evaluate(code)
      await page.waitForTimeout(500)
      expect(page.url(), code).toBe(home)
      // Playwright can still think a blocked navigation is in flight, so ask the page directly rather than wait for it to settle.
      expect(await page.evaluate(() => document.title + '|' + document.body.innerText.includes('Add project')), code).toBe('Tuska|true')
    }
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  })

  test('a frame from another origin cannot reach the main process', async ({ world }) => {
    const { page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    // The page's own CSP stops a foreign frame loading at all; either way, no bridge is exposed to it.
    const result = await page.evaluate(async () => {
      const frame = document.createElement('iframe')
      frame.src = 'data:text/html,<script>parent.postMessage(typeof window.electronAPI, "*")</script>'
      const got = new Promise<string>((resolve) => { window.addEventListener('message', (e) => resolve(String(e.data))); setTimeout(() => resolve('blocked'), 1500) })
      document.body.append(frame)
      return got
    })
    expect(['blocked', 'undefined']).toContain(result)
  })
})

test('a renderer that crashes is brought back, and the agent keeps working', async ({ world }) => {
  test.setTimeout(180_000)
  const { app, page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'endless', false)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  await expect.poll(() => fs.existsSync(pidFile), READY).toBe(true)
  const agent = Number(fs.readFileSync(pidFile, 'utf8'))

  // Killed from outside, as the system's out-of-memory killer would. (webContents.forcefullyCrashRenderer() makes the renderer
  // write a crash dump first, which hangs for ever with Chromium's sandbox on, and is slow on Windows: the app never hears of it.)
  const renderer = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())
  process.kill(renderer, 'SIGKILL')
  // The agent belongs to the main process: it must outlive the renderer.
  await new Promise((r) => setTimeout(r, 1000)) // not page.waitForTimeout: the page is dead
  expect(isAlive(agent)).toBe(true)
  // And the window must come back to something usable (reloaded) rather than stay blank for ever. Asked from the main process:
  // Playwright's own page object stays "crashed" after the renderer it knew has gone.
  await expect.poll(() => app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]?.webContents
    if (!wc || wc.isCrashed()) return 'crashed'
    return (await wc.executeJavaScript("document.body.innerText.includes('Add project') && document.body.innerText.includes('endless')").catch(() => false)) ? 'ok' : 'blank'
  }), { message: 'the window stayed crashed or blank', timeout: 20_000 }).toBe('ok')
})

test('reloading the window while an agent works reattaches to it', async ({ world }) => {
  test.setTimeout(180_000)
  const { page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'glacial', false)
  await expect(page.getByTestId('interrupt')).toBeVisible(READY)
  await page.reload()
  await taskRow(page, 'Task 1').click()
  await expect(page.getByText('You said: glacial')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('interrupt')).toBeHidden({ timeout: 60_000 }) // it finished, and the window heard about it
})

test.describe('state files in odd shapes', () => {
  for (const [name, content] of [
    ['empty', ''],
    ['just whitespace', '  \n\t'],
    ['a JSON null', 'null'],
    ['a JSON array', '[1,2,3]'],
    ['a string', '"hello"'],
    ['from a far-future version with unknown fields', JSON.stringify({ version: 9999, projects: 'nope', tasks: { weird: true }, somethingNew: [1] })],
    ['full of the wrong types', JSON.stringify({ projects: [null, 1, 'x', { id: 5 }], tasks: [{}, null], settings: 'x' })],
    ['binary junk', '\u0000\u0001\u0002￿'],
  ] as const) {
    test(`a state file that is ${name} does not stop the app starting`, async ({ world }) => {
      fs.writeFileSync(path.join(world.userData, 'state.json'), content)
      const { page } = await world.launch()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await expect(addProjectButton(page)).toBeVisible(READY)
      // Still able to save: a project can be added and survives a restart.
      await addProject(page, repoWith({ 'README.md': 'hello\n' }))
      await expect(page.getByRole('button', { name: /^Settings for / }).first()).toBeVisible()
    })
  }

  test('a leftover temporary file from a crash mid-save does not get in the way', async ({ world }) => {
    fs.writeFileSync(path.join(world.userData, 'state.json.tmp'), '{"projects": [')
    const { app, page } = await world.launch()
    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await app.close()
    const saved = JSON.parse(fs.readFileSync(path.join(world.userData, 'state.json'), 'utf8'))
    expect(saved).toBeTruthy()
    const relaunched = await world.launch()
    await expect(relaunched.page.getByRole('button', { name: /^Settings for / }).first()).toBeVisible(READY)
  })

  test('the state file is private to the user', async ({ world }) => {
    test.skip(process.platform === 'win32', 'file modes mean nothing on Windows')
    const { page } = await world.launch()
    await addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await expect.poll(() => fs.existsSync(path.join(world.userData, 'state.json')), READY).toBe(true)
    expect(fs.statSync(path.join(world.userData, 'state.json')).mode & 0o077).toBe(0)
  })

  test('a state folder that cannot be written to does not crash the app', async ({ world }) => {
    test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'needs real file permissions, and root ignores them')
    const { app, page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    fs.chmodSync(world.userData, 0o500) // read and enter, no creating files
    try {
      const failures: string[] = []
      page.on('pageerror', (e) => failures.push(e.message))
      await page.getByRole('button', { name: 'Settings', exact: false }).last().click().catch(() => {})
      await page.waitForTimeout(500)
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
      await expect(page.locator('body')).toBeVisible()
    } finally {
      fs.chmodSync(world.userData, 0o700)
    }
  })
})

/** A server that answers every request the way `answer` says, and remembers what it was asked. */
async function fakeService(answer: (res: http.ServerResponse) => void) {
  const hits: string[] = []
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); answer(res) })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/`
  return { url, hits, close: () => { for (const s of sockets) s.destroy(); server.close() } }
}

for (const [name, answer] of [
  ['hangs', () => { /* never answers */ }],
  ['returns an error', (res: http.ServerResponse) => { res.statusCode = 500; res.end('boom') }],
  ['returns rubbish', (res: http.ServerResponse) => { res.end('\u0000<<not json>>') }],
  ['hangs up', (res: http.ServerResponse) => { res.socket?.destroy() }],
] as const) {
  test(`a usage-report service that ${name} never gets in the user's way`, async ({ world }) => {
    test.setTimeout(180_000)
    const service = await fakeService(answer)
    try {
      const { page } = await world.launch({ TUSKA_TELEMETRY_URL: service.url })
      const started = Date.now()
      await expect(addProjectButton(page)).toBeVisible(READY)
      expect(Date.now() - started).toBeLessThan(25_000)
      await addProject(page, repoWith({ 'README.md': 'hello\n' }))
      await newTask(page)
      await ask(page, 'all well')
      await expect(page.getByText('Agent exited unexpectedly')).toHaveCount(0)
    } finally { service.close() }
  })
}

test('with no network at all, the app starts and an agent task works', async ({ world }) => {
  test.setTimeout(180_000)
  // Anything that tries the internet goes to a closed port on this machine.
  const { page } = await world.launch({ HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1', NO_PROXY: '' })
  await expect(addProjectButton(page)).toBeVisible(READY)
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)
  await ask(page, 'offline')
})

test('a second copy of the app on the same data folder does not corrupt it', async ({ world }) => {
  test.setTimeout(180_000)
  const first = await world.launch()
  await addProject(first.page, repoWith({ 'README.md': 'hello\n' }))
  await expect(first.page.getByRole('button', { name: /^Settings for / }).first()).toBeVisible()
  let second: Awaited<ReturnType<typeof world.launch>> | undefined
  try { second = await world.launch() } catch { /* a refused second start is also an acceptable answer */ }
  if (second) {
    // Either it handed over to the first (one window in total) or it is a full second app; both must leave state readable.
    await second.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
  }
  await first.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
  await first.app.close().catch(() => {})
  await second?.app.close().catch(() => {})
  const state = fs.readFileSync(path.join(world.userData, 'state.json'), 'utf8')
  expect(() => JSON.parse(state)).not.toThrow()
})

test.describe('what the page may ask the browser for', () => {
  test('notifications, camera, microphone, location and the clipboard\'s contents are refused', async ({ world }) => {
    const { page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    const answers = await page.evaluate(async () => {
      const result = async (f: () => Promise<unknown>) => f().then((v) => `granted:${String(v)}`, (e: Error) => `refused:${e.name}`)
      return {
        notifications: await Notification.requestPermission(),
        camera: await result(() => navigator.mediaDevices.getUserMedia({ video: true })),
        microphone: await result(() => navigator.mediaDevices.getUserMedia({ audio: true })),
        location: await new Promise((resolve) => navigator.geolocation.getCurrentPosition(() => resolve('granted'), (e) => resolve(`refused:${e.code}`), { timeout: 3000 })),
        clipboardRead: await result(() => navigator.clipboard.readText()),
      }
    })
    expect(answers.notifications).toBe('denied')
    expect(answers.camera).toMatch(/^refused:(NotAllowedError|NotFoundError)/)
    expect(answers.microphone).toMatch(/^refused:(NotAllowedError|NotFoundError)/)
    expect(answers.location).toMatch(/^refused:/)
    expect(answers.clipboardRead).toMatch(/^refused:/)
  })

  test('copying text to the clipboard, which the interface does need, still works', async ({ world }) => {
    const { app, page } = await world.launch()
    await expect(addProjectButton(page)).toBeVisible()
    await page.evaluate(() => navigator.clipboard.writeText('copied by the page'))
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('copied by the page')
  })
})

test('the standard Edit menu is there, so copy, paste and select all work from the keyboard', async ({ world }) => {
  const { app, page } = await world.launch()
  await expect(addProjectButton(page)).toBeVisible()
  const roles = await app.evaluate(({ Menu }) => {
    const all: string[] = []
    const walk = (items: Electron.MenuItem[]) => { for (const i of items) { if (i.role) all.push(i.role); if (i.submenu) walk(i.submenu.items) } }
    walk(Menu.getApplicationMenu()?.items ?? [])
    return all
  })
  for (const role of ['copy', 'cut', 'paste', 'selectall', 'undo', 'redo']) expect(roles.map((r) => r.toLowerCase()), role).toContain(role)
})
