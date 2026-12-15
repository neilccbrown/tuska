import { defineConfig } from '@playwright/test'

// Tests of the real Electron app (npm run test:electron). Separate from the browser suite because it needs the
// Electron binary and a display. By default it launches the built app from source (run `npm run build` and
// `npm run build:electron` first); set TUSKA_ELECTRON_EXE to the executable inside a packaged or installed build to test that instead.
export default defineConfig({
  testDir: 'tests/electron',
  workers: 1,
  timeout: 90_000,
  // The first thing a test waits for includes the app starting, which can take many seconds on a slow runner.
  expect: { timeout: 20_000 },
  retries: process.env.CI ? 1 : 0,
  // On CI the JSON lets scripts/playwright-summary.mjs list the tests that only passed on their retry (see electron.yml).
  reporter: [['list'], ...(process.env.CI ? ([['json', { outputFile: 'electron-results/results.json' }]] as const) : [])],
})
