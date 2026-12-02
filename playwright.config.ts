import { defineConfig } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { DATA_DIR, FAKE_ACCOUNT, FAKE_CLAUDE, FIXTURE_REPO, SERVER_PORT, TMP, WEB_PORT } from './tests/e2e/env'

// Build a clean fixture repo and data dir once, in the main process (workers re-load this file).
if (!process.env.PW_TEST_WORKER_INDEX) {
  fs.rmSync(TMP, { recursive: true, force: true })
  fs.mkdirSync(FIXTURE_REPO, { recursive: true })
  const run = (cmd: string) =>
    execSync(cmd, { cwd: FIXTURE_REPO, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  run('git init -q')
  fs.writeFileSync(`${FIXTURE_REPO}/README.md`, 'hello\n')
  run('git add -A')
  run('git commit -qm init')
}

const env = {
  FUTURE_IDE_WEB_PORT: String(WEB_PORT),
  FUTURE_IDE_SERVER_PORT: String(SERVER_PORT),
  FUTURE_IDE_DATA: DATA_DIR,
  CLAUDE_BIN: FAKE_CLAUDE, // the fake claude: no network, no cost, deterministic
  FAKE_CLAUDE_STATE: FAKE_ACCOUNT, // the fake's account-wide 5-hour meter (wiped with TMP each run)
  FAKE_CLAUDE_RESETS_IN_MIN: '150', // so the window is 2.5h old: an even 16%/h at the fake's 40%
}

export default defineConfig({
  testDir: 'tests/e2e',
  // The tests share one backend and its data directory, so run them one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    // Uses the installed Google Chrome so no browser download is needed. On CI: PW_CHANNEL= npx playwright install chromium
    channel: process.env.PW_CHANNEL === undefined ? 'chrome' : process.env.PW_CHANNEL || undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    { command: 'npx tsx server/dev-server.ts', port: SERVER_PORT, env, reuseExistingServer: false },
    // --bypass-lock lets this run alongside your own `npm run dev` for the same project.
    { command: 'npx vite --bypass-lock', port: WEB_PORT, env, reuseExistingServer: false },
  ],
})
