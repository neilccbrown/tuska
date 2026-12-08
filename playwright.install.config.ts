import { defineConfig } from '@playwright/test'

// Installs, upgrades and removes the real packages (tests/install), which changes the machine, so only CI runs it. See
// the Electron workflow for what it needs.
export default defineConfig({
  testDir: 'tests/install',
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 20_000 },
  retries: 0, // a second go would start from whatever the first left installed
  reporter: [['list']],
})
