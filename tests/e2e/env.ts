import path from 'node:path'

/** Shared by playwright.config.ts and the specs. Ports differ from the dev defaults so tests never collide with `npm run dev`. */
export const WEB_PORT = 5273
export const SERVER_PORT = 8887
export const TMP = path.resolve('tests/.tmp')
export const DATA_DIR = path.join(TMP, 'data')
/** A tiny committed repository that tasks clone from (via file://). */
export const FIXTURE_REPO = path.join(TMP, 'origin')
export const FIXTURE_URL = `file://${FIXTURE_REPO}`
/** Node projects, built by playwright.config.ts. Dependencies are local file: packages, so installs work offline. */
export const FIXTURES = path.join(TMP, 'fixtures')
export const WEB_REPO = path.join(FIXTURES, 'webapp')
export const WEB_URL = `file://${WEB_REPO}`
export const WEB2_REPO = path.join(FIXTURES, 'webapp-two')
export const WEB2_URL = `file://${WEB2_REPO}`
/** A web app whose package.json and lockfile disagree, so `npm ci` fails. */
export const BROKEN_REPO = path.join(FIXTURES, 'broken-install')
export const BROKEN_URL = `file://${BROKEN_REPO}`
export const FAKE_CLAUDE = path.resolve('tests/fixtures/fake-claude.mjs')
/** Where the fake claude keeps its account-wide 5-hour meter (see FAKE_CLAUDE_STATE in playwright.config.ts). */
export const FAKE_ACCOUNT = path.join(TMP, 'fake-account.json')
