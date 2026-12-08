import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import config from '../../vite.config'

describe('the dev server\'s Content Security Policy', () => {
  it('lets Vite start the blob: worker it needs to reload the page after a restart', () => {
    const plugin = (config.plugins as { name?: string; transformIndexHtml?: (html: string) => string }[]).find((p) => p.name === 'tuska-dev-csp')!
    const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    expect(plugin.transformIndexHtml!(html)).toContain("worker-src 'self' blob:;")
  })
})
