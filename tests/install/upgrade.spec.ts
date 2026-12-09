import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import * as current from '../e2e/helpers'
import { checkoutPath, closeApp, expectGone, isAlive, launchApp, repoWith, tempDir } from '../electron/helpers'
import { scriptBin } from '../scriptBin'
import { installer } from './installers'

/**
 * TUSKA_INSTALLER          the package just built
 * TUSKA_EXPECTED_VERSION   its version
 * TUSKA_PREVIOUS_INSTALLER the latest published release
 * TUSKA_CANDIDATE_INSTALLER the latest published release candidate
 * TUSKA_PREVIOUS_TESTS, TUSKA_CANDIDATE_TESTS
 *                          optional: the e2e helpers as they were for those versions, whose interfaces may differ
 */
const { TUSKA_INSTALLER: next, TUSKA_EXPECTED_VERSION: version, ...env } = process.env
const release = { from: env.TUSKA_PREVIOUS_INSTALLER, tests: env.TUSKA_PREVIOUS_TESTS }
const candidate = { from: env.TUSKA_CANDIDATE_INSTALLER, tests: env.TUSKA_CANDIDATE_TESTS }

const SCENARIOS = [
  { name: 'from the latest release', ...release, whileRunning: false, agentWorking: false },
  { name: 'from the latest release candidate', ...candidate, whileRunning: false, agentWorking: false },
  { name: 'while the old version is open', ...release, whileRunning: true, agentWorking: false },
  { name: 'while an agent is working', ...release, whileRunning: true, agentWorking: true },
]

const versionIn = (file: string) => /^Tuska-(.+?)-(?:linux|windows)-/.exec(path.basename(file))![1]

const appInfo = (page: Page) => page.evaluate(() => (window as unknown as { electronAPI: { getAppInfo(): Promise<{ version: string }> } }).electronAPI.getAppInfo())

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

for (const { name, from, tests, whileRunning, agentWorking } of SCENARIOS) {
  test(`upgrading ${name} keeps projects and conversations, and uninstalling keeps them too`, async () => {
    test.skip(!next || !from, 'needs TUSKA_INSTALLER and an earlier package')
    // It installs over any real copy and uses the real data folder, as an upgrade would.
    expect(process.env.CI, 'only for a CI runner').toBeTruthy()
    const old: typeof current = tests ? await import(path.resolve(tests, 'helpers.ts')) : current
    const pkg = installer()
    const scratch = tempDir()
    const appEnv = {
      CLAUDE_BIN: scriptBin(path.resolve('tests/fixtures/fake-claude.mjs')),
      CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config'),
      TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
      FAKE_CLAUDE_PID_FILE: path.join(scratch, 'agent.pid'),
      FAKE_CLAUDE_COMMAND_PID_FILE: path.join(scratch, 'command.pid'),
      TUSKA_ALLOW_LOCAL_GIT: '1',
    }
    process.env.TUSKA_ELECTRON_EXE = pkg.exe
    // The process is kept from the start: Playwright will not hand it out once the app has gone.
    const apps: { app: ElectronApplication; child: ChildProcess }[] = []
    let installed = false
    let userData = ''
    const open = async () => {
      const launched = await launchApp(undefined, appEnv)
      const child = launched.app.process()
      apps.push({ app: launched.app, child })
      return { ...launched, child, userData: await launched.app.evaluate(({ app }) => app.getPath('userData')) }
    }

    try {
      let checkout = ''
      let running: Awaited<ReturnType<typeof open>> | undefined
      let agent = 0
      let command = 0
      await test.step(`install ${versionIn(from!)} and use it`, async () => {
        await pkg.install(from!)
        installed = true
        pkg.expectInstalled(versionIn(from!))
        const opened = await open()
        const { app, page } = opened
        userData = opened.userData
        await old.addProject(page, repoWith({ 'README.md': 'hello\n' }))
        await old.newTask(page)
        await old.ask(page, 'before the upgrade')
        checkout = await checkoutPath(page)
        if (agentWorking) {
          // "run-command" has the agent start a command that never ends and wait for it, so it is still at work throughout.
          await current.prompt(page).fill('run-command')
          await current.prompt(page).press('Enter')
          await expect.poll(() => fs.existsSync(appEnv.FAKE_CLAUDE_COMMAND_PID_FILE), { timeout: 30_000 }).toBe(true)
          agent = Number(fs.readFileSync(appEnv.FAKE_CLAUDE_PID_FILE, 'utf8'))
          command = Number(fs.readFileSync(appEnv.FAKE_CLAUDE_COMMAND_PID_FILE, 'utf8'))
        }
        await page.waitForTimeout(2000) // for the state to be saved
        if (whileRunning) running = opened
        else await closeApp(app)
      })

      await test.step(`upgrade to ${version}`, async () => {
        await pkg.install(next!)
        pkg.expectInstalled(version!)
      })

      if (running) {
        const { app, page, child } = running
        await test.step(pkg.closesRunningApp ? 'the installer closed the old version' : 'the old version carries on until closed', async () => {
          if (pkg.closesRunningApp) await expect.poll(() => hasExited(child), { timeout: 60_000 }).toBe(true)
          else {
            expect((await appInfo(page)).version).toBe(versionIn(from!))
            if (agentWorking) expect([isAlive(agent), isAlive(command)], 'the agent is left to carry on').toEqual([true, true])
            await closeApp(app) // "Quit anyway"
            await expect.poll(() => hasExited(child)).toBe(true)
          }
          // Either way the agent, and the command it started, do not outlive the app.
          if (agentWorking) for (const pid of [agent, command]) await expectGone(pid)
        })
      }

      await test.step('carry on where it left off', async () => {
        const { app, page, userData: dir } = await open()
        expect((await appInfo(page)).version).toBe(version)
        expect(dir).toBe(userData)
        await current.taskRow(page, 'Task 1').click()
        await expect(page.getByText('You said: before the upgrade')).toBeVisible()
        if (agentWorking) await expect(page.getByText('run-command', { exact: true })).toBeVisible() // the prompt that was cut short
        expect(fs.existsSync(path.join(checkout, 'README.md'))).toBe(true)
        await current.ask(page, 'after the upgrade')
        await expect(page.getByText('Session was resumed.')).toBeVisible()
        await closeApp(app)
      })

      await test.step('uninstall', async () => {
        await pkg.uninstall()
        installed = false
        expect(fs.existsSync(path.join(userData, 'state.json'))).toBe(true)
      })
    } finally {
      // The next scenario starts from nothing, whatever happened to this one.
      for (const { app, child } of apps) if (!hasExited(child)) await closeApp(app)
      if (installed) await pkg.uninstall().catch((e) => console.error('Could not uninstall', e))
      if (userData) fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  })
}
