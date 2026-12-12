// `npm run test:lan`: the tests of remote mode (docs/LAN_RUNNING.md) against the real `npm run dev` and `npm run dogfood`
// scripts, one after the other (each needs a fresh server, because the last test locks the login out). Extra arguments go to Playwright.
import { spawnSync } from 'node:child_process'

let failed = false
for (const mode of ['dev', 'dogfood']) {
  console.log(`\n=== remote mode, npm run ${mode} ===`)
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'test', '-c', 'playwright.lan.config.ts', ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, TUSKA_LAN_MODE: mode }, shell: process.platform === 'win32',
  })
  if (r.status !== 0) failed = true
}
process.exit(failed ? 1 : 0)
