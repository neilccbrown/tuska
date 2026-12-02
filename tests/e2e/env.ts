import path from 'node:path'

/** Shared by playwright.config.ts and the specs. Ports differ from the dev defaults so tests never collide with `npm run dev`. */
export const WEB_PORT = 5273
export const SERVER_PORT = 8887
export const TMP = path.resolve('tests/.tmp')
export const DATA_DIR = path.join(TMP, 'data')
/** A tiny committed repository that tasks clone from (via file://). */
export const FIXTURE_REPO = path.join(TMP, 'origin')
export const FIXTURE_URL = `file://${FIXTURE_REPO}`
export const FAKE_CLAUDE = path.resolve('tests/fixtures/fake-claude.mjs')
/** Where the fake claude keeps its account-wide 5-hour meter (see FAKE_CLAUDE_STATE in playwright.config.ts). */
export const FAKE_ACCOUNT = path.join(TMP, 'fake-account.json')
