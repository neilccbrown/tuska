/**
 * Stands in for '@playwright/test' during a coverage run (tsconfig.json here maps the import), so the unmodified specs
 * record the browser's JavaScript coverage. Each test's pages are watched from when they open until the test ends.
 */
import { test as base } from 'playwright/test'
import fs from 'node:fs'
import path from 'node:path'

export * from 'playwright/test'

const DIR = process.env.TUSKA_COVERAGE_BROWSER_DIR!
let n = 0

export const test = base.extend({
  context: async ({ context }, use) => {
    const pages = new Set<import('playwright/test').Page>()
    const start = (page: import('playwright/test').Page) => {
      pages.add(page)
      page.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => {})
    }
    context.pages().forEach(start)
    context.on('page', start)
    await use(context)
    for (const page of pages) {
      if (page.isClosed()) continue
      const entries = await page.coverage.stopJSCoverage().catch(() => [])
      // Only the app's own modules: the dev server's own client, dependencies and Vue internals are not ours.
      const ours = entries.filter((e) => /\/src\//.test(e.url) && !/node_modules/.test(e.url))
      if (ours.length) fs.writeFileSync(path.join(DIR, `${process.pid}-${n++}.json`), JSON.stringify(ours))
    }
  },
})
