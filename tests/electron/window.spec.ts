import { expect, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import { addProject, ask, newTask } from '../e2e/helpers'
import { expectGone, isAlive, repoWith, test } from './helpers'

const mac = process.platform === 'darwin'

const windows = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
/** Asks for these after replying, as the app may be gone before a reply could be sent. */
const closeWindow = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50) })
const quit = (app: ElectronApplication) => app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50) })

test(`closing the window ${mac ? 'leaves the app running on macOS' : 'quits the app'}`, async ({ world }) => {
  const { app, page } = await world.launch()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await closeWindow(app)
  if (mac) {
    await expect.poll(() => windows(app)).toBe(0)
    expect(app.process().exitCode).toBeNull()
  } else await exited
})

test('quitting while an agent works asks first: Cancel keeps it going, "Quit anyway" stops it', async ({ world }) => {
  test.setTimeout(180_000)
  const { app, page } = await world.launch()
  await addProject(page, repoWith({ 'README.md': 'hello\n' }))
  await newTask(page)

  // The native dialog cannot be clicked from here, so answer in its place.
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { asked: string[]; answer: number }
    g.asked = []
    g.answer = 0 // Cancel
    dialog.showMessageBoxSync = ((...args: unknown[]) => {
      g.asked.push((args.at(-1) as { message: string }).message)
      return g.answer
    }) as typeof dialog.showMessageBoxSync
  })
  const asked = () => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)

  await ask(page, 'endless', false)
  const pidFile = world.fakeEnv.FAKE_CLAUDE_PID_FILE
  await expect.poll(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')), { timeout: 30_000 }).toBeTruthy()
  const agent = Number(fs.readFileSync(pidFile, 'utf8'))

  await quit(app)
  await expect.poll(asked).toEqual(['An agent is still working.'])
  // On Windows and Linux closing the window would quit, so it asks too.
  if (!mac) {
    await closeWindow(app)
    await expect.poll(async () => (await asked()).length).toBe(2)
  }
  expect(await windows(app)).toBe(1)
  expect(isAlive(agent)).toBe(true)

  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await app.evaluate(() => { (globalThis as unknown as { answer: number }).answer = 1 })
  await quit(app)
  await exited
  await expectGone(agent)
})

test('web links open in the system browser, and the window never leaves the app', async ({ world }) => {
  const { app, page } = await world.launch()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { opened: string[] }
    g.opened = []
    shell.openExternal = async (url) => { g.opened.push(url) }
  })
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
  const home = page.url()

  await page.evaluate(() => {
    window.open('https://example.com/docs')
    window.open('file:///etc/passwd') // not a web address: ignored
    location.href = 'https://example.com/elsewhere'
  })
  await expect.poll(opened).toEqual(['https://example.com/docs'])
  await page.waitForTimeout(500) // time for a navigation to happen, were it allowed
  expect(page.url()).toBe(home)
  expect(await windows(app)).toBe(1)
})

test('the menu bar is hidden until Alt is pressed', async ({ world }) => {
  test.skip(mac, 'the macOS menu bar is global and always shown')
  const { app, page } = await world.launch()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
  const state = () => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return { autoHide: win.autoHideMenuBar, visible: win.isMenuBarVisible() }
  })
  // Hiding is automatic, not the window having no menu: that is what lets Alt bring it back.
  expect(await state()).toEqual({ autoHide: true, visible: false })

  const pressAlt = () => app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt' })
    webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' })
  })
  await pressAlt()
  await expect.poll(async () => (await state()).visible).toBe(true)
  await pressAlt()
  await expect.poll(async () => (await state()).visible).toBe(false)
})
