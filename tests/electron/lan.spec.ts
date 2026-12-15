import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { scriptBin } from '../scriptBin'
import { PASSWORD, SERVER_PORT, WEB_PORT } from '../lan/env'
import { registerLanSuite } from '../lan/suite'
import { closeApp, launchApp, repoWith, tempDir, type Launched } from './helpers'

// The Electron app in remote mode (docs/LAN_RUNNING.md): its own window as usual, and the same page and API for browsers on other
// machines, behind a password. The checks are the ones the dev server gets (tests/lan/suite.ts), run in a browser outside the app.
const userData = tempDir()
const scratch = tempDir()
let launched: Launched | undefined
let fixture = ''

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  CLAUDE_BIN: scriptBin(path.resolve('tests/fixtures/fake-claude.mjs')),
  CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config'),
  FAKE_CLAUDE_STATE: path.join(scratch, 'account.json'),
  TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
  TUSKA_ALLOW_LOCAL_GIT: '1',
  TUSKA_WEB_PORT: String(WEB_PORT),
  ...extra,
})

registerLanSuite({
  mode: 'electron',
  baseURL: `http://127.0.0.1:${WEB_PORT}`,
  fixtureUrl: () => fixture,
  hostPage: () => launched!.page,
  async start() {
    fixture = repoWith({ 'README.md': 'hello\n' })
    launched = await launchApp(userData, env({ TUSKA_HOST: 'all', TUSKA_PASSWORD: PASSWORD }))
  },
  async stop() {
    if (launched) await closeApp(launched.app)
    for (const dir of [userData, scratch]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  },
})

test.describe('the app itself', () => {
  // Registered after the suite, so it runs once the suite's server is up (and after its last test, which locks sign-in out).
  test('its own window needs no password, and still works while it serves the network', async () => {
    const page = launched!.page
    await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
    await expect(page.getByLabel('Password')).toHaveCount(0)
  })
})

test.describe('starting', () => {
  test('refuses to start in remote mode without a password, or with a weak one, and says why', () => {
    test.setTimeout(120_000)
    const exe = process.env.TUSKA_ELECTRON_EXE ? path.resolve(process.env.TUSKA_ELECTRON_EXE) : (createRequire(import.meta.url)('electron') as string)
    for (const [extra, message] of [[{}, /needs a password/], [{ TUSKA_PASSWORD: 'short' }, /at least 12 characters/]] as const) {
      const dir = tempDir()
      try {
        // As launchApp does: without Chromium's sandbox unless the run is of an installed package set up for it (CI's Linux runners cannot run it otherwise).
        const sandbox = process.env.TUSKA_ELECTRON_SANDBOX === '1' ? [] : ['--no-sandbox']
        const r = spawnSync(exe, [...(process.env.TUSKA_ELECTRON_EXE ? [] : ['.']), ...sandbox, `--user-data-dir=${dir}`], {
          env: { ...process.env, TUSKA_REMOTE: '1', TUSKA_WEB_PORT: String(SERVER_PORT), ...extra },
          encoding: 'utf8', timeout: 90_000,
        })
        expect(r.status).toBe(1)
        expect(r.stderr).toMatch(message)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      }
    }
  })
})
