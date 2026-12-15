import { execFileSync } from 'node:child_process'
import path from 'node:path'

/**
 * Shared by playwright.config.ts and the specs. The test servers get free ports chosen once per run, so they never collide
 * with `npm run dev` or with another clone's tests. The first load (the main Playwright process) picks them and stores them
 * in the environment, which the workers inherit, so every load of this file agrees.
 */
function ports(): [number, number] {
  const have = [process.env.TUSKA_E2E_WEB_PORT, process.env.TUSKA_E2E_SERVER_PORT].map(Number)
  if (have.every((p) => p > 0)) return have as [number, number]
  const picked = JSON.parse(execFileSync(process.execPath, [path.resolve('scripts/free-ports.mjs'), '2'], { encoding: 'utf8' })) as [number, number]
  process.env.TUSKA_E2E_WEB_PORT = String(picked[0])
  process.env.TUSKA_E2E_SERVER_PORT = String(picked[1])
  return picked
}
export const [WEB_PORT, SERVER_PORT] = ports()
/** A file: URL for a local path; on Windows the drive letter needs the extra slash (file:///C:/...), as on POSIX paths. */
export const fileUrl = (p: string) => `file://${p.startsWith('/') ? '' : '/'}${p.replaceAll(path.sep, '/')}`
export const TMP = path.resolve('tests/.tmp')
export const DATA_DIR = path.join(TMP, 'data')
/** The server's Claude config dir, so tests never read the developer's own; its settings.json picks the default effort. */
export const CLAUDE_CONFIG = path.join(TMP, 'claude-config')
/** A tiny committed repository that tasks clone from (via file://). */
export const FIXTURE_REPO = path.join(TMP, 'origin')
export const FIXTURE_URL = fileUrl(FIXTURE_REPO)
/** Node projects, built by playwright.config.ts. Dependencies are local file: packages, so installs work offline. */
export const FIXTURES = path.join(TMP, 'fixtures')
export const WEB_REPO = path.join(FIXTURES, 'webapp')
export const WEB_URL = fileUrl(WEB_REPO)
export const WEB2_REPO = path.join(FIXTURES, 'webapp-two')
export const WEB2_URL = fileUrl(WEB2_REPO)
/** A repository holding one 100-line file (`long.txt`: "line 1" ... "line 100"), for the diff view's collapsing of unchanged lines. */
export const LONG_REPO = path.join(FIXTURES, 'long-file')
export const LONG_URL = fileUrl(LONG_REPO)
/** A plain command-line program (no web framework): `npm start` runs it, prints a line and exits. */
export const CLI_REPO = path.join(FIXTURES, 'cli-app')
export const CLI_URL = fileUrl(CLI_REPO)
/** A web app whose package.json and lockfile disagree, so `npm ci` fails. */
export const BROKEN_REPO = path.join(FIXTURES, 'broken-install')
export const BROKEN_URL = fileUrl(BROKEN_REPO)
export const FAKE_CLAUDE = path.resolve('tests/fixtures/fake-claude.mjs')
export const FAKE_CODEX = path.resolve('tests/fixtures/fake-codex.mjs')
export const FAKE_COPILOT = path.resolve('tests/fixtures/fake-copilot.js')
export const FAKE_PI = path.resolve('tests/fixtures/fake-pi.mjs')
/** Where the fake claude keeps its account-wide 5-hour meter (see FAKE_CLAUDE_STATE in playwright.config.ts). */
export const FAKE_ACCOUNT = path.join(TMP, 'fake-account.json')
/** Dogfood tests: the "app's own repo" is a clone of DOGFOOD_ORIGIN; the restart "supervisor" is just a file the test looks for. */
export const DOGFOOD_ORIGIN = path.join(FIXTURES, 'dogfood-origin')
export const DOGFOOD_REPO = path.join(FIXTURES, 'dogfood-self')
export const DOGFOOD_RESTART_FILE = path.join(TMP, 'restart-requested')
