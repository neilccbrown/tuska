import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Shared by playwright.lan.config.ts, tests/lan/ and tests/electron/lan.spec.ts: the tests of remote mode (docs/LAN_RUNNING.md).
 * Its own folder and ports, so it can run alongside `npm run dev`, the browser suite and other clones' tests.
 */
function ports(): [number, number] {
  const have = [process.env.TUSKA_LAN_WEB_PORT, process.env.TUSKA_LAN_SERVER_PORT].map(Number)
  if (have.every((p) => p > 0)) return have as [number, number]
  const picked = JSON.parse(execFileSync(process.execPath, [path.resolve('scripts/free-ports.mjs'), '2'], { encoding: 'utf8' })) as [number, number]
  process.env.TUSKA_LAN_WEB_PORT = String(picked[0])
  process.env.TUSKA_LAN_SERVER_PORT = String(picked[1])
  return picked
}
export const [WEB_PORT, SERVER_PORT] = ports()
export const TMP = path.resolve('tests/.tmp-lan')
export const DATA_DIR = path.join(TMP, 'data')
export const CLAUDE_CONFIG = path.join(TMP, 'claude-config')
export const FIXTURE_REPO = path.join(TMP, 'origin')
export const FIXTURE_URL = pathToFileURL(FIXTURE_REPO).href
export const DOGFOOD_ORIGIN = path.join(TMP, 'dogfood-origin')
export const DOGFOOD_REPO = path.join(TMP, 'dogfood-self')
export const FAKE_CLAUDE = path.resolve('tests/fixtures/fake-claude.mjs')
export const FAKE_ACCOUNT = path.join(TMP, 'fake-account.json')

export const PASSWORD = 'correct horse battery staple'

/** An address of this machine that is not loopback, if it has one: what another computer on the LAN would use. */
export function lanAddress(): string | undefined {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address
  }
  return undefined
}
