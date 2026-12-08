import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import * as current from '../e2e/helpers'
import { checkoutPath, closeApp, launchApp, repoWith, tempDir } from '../electron/helpers'
import { scriptBin } from '../scriptBin'
import { installer } from './installers'

/**
 * TUSKA_INSTALLER          the package just built
 * TUSKA_PREVIOUS_INSTALLER the latest published one
 * TUSKA_EXPECTED_VERSION   the version of the package just built
 * TUSKA_PREVIOUS_TESTS     optional: the e2e helpers as they were for the previous version, whose interface may differ
 */
const { TUSKA_INSTALLER: next, TUSKA_PREVIOUS_INSTALLER: previous, TUSKA_EXPECTED_VERSION: version, TUSKA_PREVIOUS_TESTS: previousTests } = process.env

const versionIn = (file: string) => /^Tuska-(.+?)-(?:linux|windows)-/.exec(path.basename(file))![1]

const appInfo = (page: Page) => page.evaluate(() => (window as unknown as { electronAPI: { getAppInfo(): Promise<{ version: string }> } }).electronAPI.getAppInfo())

test('upgrading from the previous release keeps projects and conversations, and uninstalling keeps them too', async () => {
  test.skip(!next || !previous, 'needs TUSKA_INSTALLER and TUSKA_PREVIOUS_INSTALLER')
  // It installs over any real copy and uses the real data folder, as an upgrade would.
  expect(process.env.CI, 'only for a CI runner').toBeTruthy()
  const old: typeof current = previousTests ? await import(path.resolve(previousTests, 'helpers.ts')) : current
  const pkg = installer()
  const scratch = tempDir()
  const env = {
    CLAUDE_BIN: scriptBin(path.resolve('tests/fixtures/fake-claude.mjs')),
    CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config'),
    TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
    TUSKA_ALLOW_LOCAL_GIT: '1',
  }
  process.env.TUSKA_ELECTRON_EXE = pkg.exe
  const open = async () => {
    const launched = await launchApp(undefined, env)
    return { ...launched, userData: await launched.app.evaluate(({ app }) => app.getPath('userData')) }
  }

  let userData = ''
  let checkout = ''
  await test.step(`install ${versionIn(previous!)} and use it`, async () => {
    pkg.install(previous!)
    pkg.expectInstalled(versionIn(previous!))
    const { app, page, userData: dir } = await open()
    userData = dir
    await old.addProject(page, repoWith({ 'README.md': 'hello\n' }))
    await old.newTask(page)
    await old.ask(page, 'before the upgrade')
    checkout = await checkoutPath(page)
    await page.waitForTimeout(2000) // for the state to be saved
    await closeApp(app)
  })

  await test.step(`upgrade to ${version}`, async () => {
    pkg.install(next!)
    pkg.expectInstalled(version!)
  })

  await test.step('carry on where it left off', async () => {
    const { app, page, userData: dir } = await open()
    expect((await appInfo(page)).version).toBe(version)
    expect(dir).toBe(userData)
    await current.taskRow(page, 'Task 1').click()
    await expect(page.getByText('You said: before the upgrade')).toBeVisible()
    expect(fs.existsSync(path.join(checkout, 'README.md'))).toBe(true)
    await current.ask(page, 'after the upgrade')
    await expect(page.getByText('Session was resumed.')).toBeVisible()
    await closeApp(app)
  })

  await test.step('uninstall', async () => {
    await pkg.uninstall()
    expect(fs.existsSync(path.join(userData, 'state.json'))).toBe(true)
  })
})
