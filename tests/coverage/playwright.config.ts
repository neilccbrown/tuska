/**
 * Runs the browser tests (tests/e2e) with coverage on: the browser's JS from the specs, and the backend's from V8.
 * Run it with `node tests/coverage/run.mjs [specs]`, which also writes the report to tests/.tmp/coverage. Needs
 * `npm i --no-save monocart-coverage-reports` (it is not a dependency of the project).
 */
import { defineConfig } from '@playwright/test'
import path from 'node:path'
import base from '../../playwright.config'

// Only after the base config has loaded (it edits NODE_OPTIONS itself).
const preload = path.resolve('tests/coverage/flush.cjs')
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require ${preload}`.trim()

export default defineConfig({
  ...base,
  testDir: path.resolve('tests/e2e'),
  // Commands otherwise run from this file's folder.
  webServer: (base.webServer as any[]).map((w) => ({ ...w, cwd: process.cwd() })),
  tsconfig: path.resolve('tests/coverage/tsconfig.json'),
  outputDir: path.resolve('tests/.tmp/pw-results'),
  reporter: [['list']],
})
