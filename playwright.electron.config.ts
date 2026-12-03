import { defineConfig } from '@playwright/test'

// Smoke test of the real Electron app (npm run test:electron). Separate from the browser suite because it needs the
// Electron binary and a display. By default it launches the built app from source (run `npm run build` and
// `npm run build:electron` first); set TUSKA_ELECTRON_EXE to the executable inside a packaged build to test that instead.
export default defineConfig({
  testDir: 'tests/electron',
  workers: 1,
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
})
