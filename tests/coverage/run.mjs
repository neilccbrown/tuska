// node tests/coverage/run.mjs [playwright args…]   →   tests/.tmp/coverage/ (open index.html for the report)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('tests/.tmp')
const node = path.join(root, 'cov-node')
const browser = path.join(root, 'cov-browser')
const out = path.join(root, 'coverage')
for (const d of [node, browser, out]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }) }
// The Playwright config wipes tests/.tmp on start, so keep the raw data elsewhere.
const keep = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'tuska-cov-'))
const env = { ...process.env, NODE_V8_COVERAGE: path.join(keep, 'node'), TUSKA_COVERAGE_BROWSER_DIR: path.join(keep, 'browser') }
fs.mkdirSync(env.NODE_V8_COVERAGE); fs.mkdirSync(env.TUSKA_COVERAGE_BROWSER_DIR)
const r = spawnSync('npx', ['playwright', 'test', '-c', 'tests/coverage/playwright.config.ts', ...process.argv.slice(2)], { stdio: 'inherit', env })
fs.mkdirSync(out, { recursive: true })
spawnSync('node', ['tests/coverage/report.mjs', env.NODE_V8_COVERAGE, env.TUSKA_COVERAGE_BROWSER_DIR, out], { stdio: 'inherit' })
console.log(`raw data: ${keep}`)
process.exit(r.status ?? 1)
