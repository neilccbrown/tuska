import { defineConfig } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { CLAUDE_CONFIG, DATA_DIR, DOGFOOD_ORIGIN, DOGFOOD_REPO, FAKE_ACCOUNT, FAKE_CLAUDE, FIXTURE_REPO, PASSWORD, SERVER_PORT, TMP, WEB_PORT } from './tests/lan/env'

// Tests of remote mode (docs/LAN_RUNNING.md) through the real start-up scripts: `TUSKA_LAN_MODE=dev` runs `npm run dev`'s script,
// `TUSKA_LAN_MODE=dogfood` runs `npm run dogfood`'s. `npm run test:lan` runs both. The Electron build has its own spec,
// tests/electron/lan.spec.ts, which shares tests/lan/suite.ts.
const mode = process.env.TUSKA_LAN_MODE === 'dogfood' ? 'dogfood' : 'dev'
const git = (cwd: string, cmd: string) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })

if (!process.env.PW_TEST_WORKER_INDEX) {
  fs.rmSync(TMP, { recursive: true, force: true })
  fs.mkdirSync(CLAUDE_CONFIG, { recursive: true })
  fs.writeFileSync(`${CLAUDE_CONFIG}/settings.json`, JSON.stringify({ effortLevel: 'high' }))
  fs.mkdirSync(FIXTURE_REPO, { recursive: true })
  git(FIXTURE_REPO, 'git init -q'); fs.writeFileSync(`${FIXTURE_REPO}/README.md`, 'hello\n'); git(FIXTURE_REPO, 'git add -A'); git(FIXTURE_REPO, 'git commit -qm init')
  // The "app's own repository" the dogfood mode may pull: a clone with an upstream.
  fs.mkdirSync(DOGFOOD_ORIGIN, { recursive: true })
  git(DOGFOOD_ORIGIN, 'git init -q'); fs.writeFileSync(`${DOGFOOD_ORIGIN}/README.md`, 'v1\n'); git(DOGFOOD_ORIGIN, 'git add -A'); git(DOGFOOD_ORIGIN, 'git commit -qm v1')
  execSync(`git clone -q "${DOGFOOD_ORIGIN}" "${DOGFOOD_REPO}"`, { stdio: 'pipe' })
}

// As in playwright.config.ts: a Tuska task's own port and port guard must not leak into the servers under test.
delete process.env.PORT
delete process.env.TUSKA_PORT
if (process.env.NODE_OPTIONS) process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--require\s+"?[^\s"]*port-guard\.cjs"?/g, '').trim()

export default defineConfig({
  testDir: 'tests/lan',
  testMatch: '*.spec.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    channel: process.env.PW_CHANNEL === undefined ? 'chrome' : process.env.PW_CHANNEL || undefined,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: `node scripts/dev.mjs${mode === 'dogfood' ? ' --dogfood' : ''}`,
    port: WEB_PORT,
    reuseExistingServer: false,
    timeout: 120_000,
    // The default is SIGKILL, which gives scripts/dev.mjs no chance to stop the stack it supervises (dogfood runs it in its own process group).
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    env: {
      TUSKA_HOST: 'all', // listen on every interface, as the docs describe
      TUSKA_PASSWORD: PASSWORD,
      TUSKA_VITE_BYPASS_LOCK: '1', // so this can run while your own `npm run dev` is up
      TUSKA_WEB_PORT: String(WEB_PORT),
      TUSKA_SERVER_PORT: String(SERVER_PORT),
      TUSKA_DATA: DATA_DIR,
      CLAUDE_CONFIG_DIR: CLAUDE_CONFIG,
      TUSKA_ALLOW_LOCAL_GIT: '1',
      TUSKA_DOGFOOD: mode === 'dogfood' ? '1' : '0',
      TUSKA_DOGFOOD_REPO: DOGFOOD_REPO,
      TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*',
      CLAUDE_BIN: FAKE_CLAUDE,
      FAKE_CLAUDE_STATE: FAKE_ACCOUNT,
    },
  },
})
