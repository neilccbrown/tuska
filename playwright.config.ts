import { defineConfig } from '@playwright/test'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { BROKEN_REPO, CLI_REPO, CLAUDE_CONFIG, DOGFOOD_ORIGIN, DOGFOOD_REPO, DOGFOOD_RESTART_FILE, DATA_DIR, FAKE_ACCOUNT, FAKE_CLAUDE, FAKE_CODEX, FAKE_COPILOT, FAKE_PI, FIXTURE_REPO, LONG_REPO, SERVER_PORT, TMP, WEB2_REPO, WEB_PORT, WEB_REPO } from './tests/e2e/env'

// Build a clean fixture repo and data dir once, in the main process (workers re-load this file).
if (!process.env.PW_TEST_WORKER_INDEX) {
  fs.rmSync(TMP, { recursive: true, force: true })
  fs.mkdirSync(FIXTURE_REPO, { recursive: true })
  fs.mkdirSync(CLAUDE_CONFIG, { recursive: true })
  fs.writeFileSync(`${CLAUDE_CONFIG}/settings.json`, JSON.stringify({ effortLevel: 'high' }))
  const run = (cmd: string) =>
    execSync(cmd, { cwd: FIXTURE_REPO, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  run('git init -q')
  fs.writeFileSync(`${FIXTURE_REPO}/README.md`, 'hello\n')
  run('git add -A')
  run('git commit -qm init')

  // Node projects for the setup tests. They use a local package called "vite" so they count as web apps, and local file:
  // dependencies so `npm ci` works offline. node_modules is deliberately NOT in .gitignore: the app must hide it itself.
  const nodeProject = (dir: string, name: string, extraPkg: object = {}, breakLock = false) => {
    const write = (f: string, c: string) => { fs.mkdirSync(`${dir}/${f.split('/').slice(0, -1).join('/')}`, { recursive: true }); fs.writeFileSync(`${dir}/${f}`, c) }
    fs.mkdirSync(dir, { recursive: true })
    write('package.json', JSON.stringify({ name, version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' }, devDependencies: { vite: 'file:./fake-vite' }, scripts: { 'serve:app': 'vite --port 8081' }, ...extraPkg }, null, 2))
    write('local-dep/package.json', JSON.stringify({ name: 'local-dep', version: '1.0.0' }))
    write('fake-vite/package.json', JSON.stringify({ name: 'vite', version: '1.0.0' }))
    write('README.md', `${name}\n`)
    // A tiny "dev server" for the dev-server tests: answers on $PORT, which the app sets for the task.
    write('serve.mjs', "import http from 'node:http'\nhttp.createServer((q, s) => s.end(`dev server on ${process.env.PORT}`)).listen(Number(process.env.PORT), () => console.log('listening on ' + process.env.PORT))\n")
    const sh = (cmd: string) => execSync(cmd, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    sh('git init -q')
    sh('npm install --package-lock-only --offline --no-audit --no-fund --ignore-scripts')
    if (breakLock) write('package.json', JSON.stringify({ name, version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep', 'not-in-lock': 'file:./local-dep' }, devDependencies: { vite: 'file:./fake-vite' }, scripts: { 'serve:app': 'vite --port 8081' } }, null, 2))
    sh('git add -A'); sh('git commit -qm init')
  }
  // The "app's own repository" for the dogfood tests: a clone with an upstream to pull from.
  fs.mkdirSync(DOGFOOD_ORIGIN, { recursive: true })
  const inOrigin = (cmd: string, cwd = DOGFOOD_ORIGIN) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  inOrigin('git init -q'); fs.writeFileSync(`${DOGFOOD_ORIGIN}/README.md`, 'v1\n'); inOrigin('git add -A'); inOrigin('git commit -qm v1')
  execSync(`git clone -q "${DOGFOOD_ORIGIN}" "${DOGFOOD_REPO}"`, { stdio: 'pipe' })
  // A non-web program: no framework, so no dev server; `npm start` is the guess for how to run it.
  fs.mkdirSync(CLI_REPO, { recursive: true })
  fs.writeFileSync(`${CLI_REPO}/package.json`, JSON.stringify({ name: 'cli-app', version: '1.0.0', private: true, scripts: { start: 'node app.mjs' } }, null, 2))
  fs.writeFileSync(`${CLI_REPO}/app.mjs`, "console.log('hello from cli-app')\n")
  const inCli = (cmd: string) => execSync(cmd, { cwd: CLI_REPO, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  inCli('git init -q'); inCli('git add -A'); inCli('git commit -qm init')
  fs.mkdirSync(LONG_REPO, { recursive: true })
  fs.writeFileSync(`${LONG_REPO}/long.txt`, Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n`).join(''))
  const inLong = (cmd: string) => execSync(cmd, { cwd: LONG_REPO, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  inLong('git init -q'); inLong('git add -A'); inLong('git commit -qm init')
  nodeProject(WEB_REPO, 'webapp')
  nodeProject(WEB2_REPO, 'webapp-two')
  nodeProject(BROKEN_REPO, 'broken-install', {}, true)
}

// Inside a Tuska task, PORT/TUSKA_PORT and the port guard (in NODE_OPTIONS) would move our test servers onto the task's
// dev-server port, and leak into the app's own children, which the tests check. The test servers use their own free ports.
delete process.env.PORT
delete process.env.TUSKA_PORT
if (process.env.NODE_OPTIONS) process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.replace(/--require\s+"?[^\s"]*port-guard\.cjs"?/g, '').trim()

const env = {
  TUSKA_WEB_PORT: String(WEB_PORT),
  TUSKA_SERVER_PORT: String(SERVER_PORT),
  TUSKA_DATA: DATA_DIR,
  CLAUDE_CONFIG_DIR: CLAUDE_CONFIG,
  TUSKA_ALLOW_LOCAL_GIT: '1', // the fixtures are cloned from disk, which the app otherwise refuses (electron/gitUrl.ts)
  TUSKA_DOGFOOD: '1', // dogfood mode, pointed at fixtures so a test can never touch this checkout or restart anything
  TUSKA_DOGFOOD_REPO: DOGFOOD_REPO,
  TUSKA_RESTART_FILE: DOGFOOD_RESTART_FILE,
  // Canaries for the environment allow-list (electron/env.ts): the first two must NOT reach the agent, the third is let through.
  TUSKA_CANARY_NPM_TOKEN: 'canary', TUSKA_CANARY_AWS_SECRET: 'canary', TUSKA_CANARY_PASSED: 'canary',
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', // as if inherited from a Claude session: it forces `default` permission mode, so the app must drop it
  TUSKA_ENV_PASSTHROUGH: 'FAKE_CLAUDE_*,TUSKA_CANARY_PASSED', // the fake claude's own settings, and one canary
  CLAUDE_BIN: FAKE_CLAUDE, // the fake claude: no network, no cost, deterministic
  CODEX_BIN: FAKE_CODEX, // likewise for Codex
  PI_BIN: FAKE_PI, // and pi
  COPILOT_CLI_PATH: FAKE_COPILOT, // and Copilot (which the fake only signs in and lists a model for)
  FAKE_CLAUDE_STATE: FAKE_ACCOUNT, // the fake's account-wide 5-hour meter (wiped with TMP each run)
  FAKE_CLAUDE_RESETS_IN_MIN: '150', // so the window is 2.5h old: an even 16%/h at the fake's 40%
}

export default defineConfig({
  testDir: 'tests/e2e',
  // The tests share one backend and its data directory, so run them one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ...(process.env.CI ? [] : ([['html', { open: 'never' }]] as const)),
    // On CI each shard writes a blob; the merge job turns them into the JSON for scripts/playwright-summary.mjs and the HTML
    // report. 'github' annotates failures on the run.
    ...(process.env.CI ? ([['blob'], ['github']] as const) : []),
  ],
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
