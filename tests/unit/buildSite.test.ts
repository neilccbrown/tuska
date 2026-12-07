import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript build script
import { buildSite, insertAfterTitle, renderReadme, slugger } from '../../scripts/build-site.mjs'

const BLOB = 'https://github.com/neilccbrown/tuska/blob/main'

describe('website build', () => {
  it('makes the same heading anchors as GitHub', () => {
    const slug = slugger()
    expect(slug('Configuration (optional, for power users)')).toBe('configuration-optional-for-power-users')
    expect(slug("Isn't this like `X`?")).toBe('isnt-this-like-x')
    expect(slug('Twice')).toBe('twice')
    expect(slug('Twice')).toBe('twice-1')
  })

  it('points relative links at GitHub and leaves the rest alone', () => {
    const { html } = renderReadme('[a](SECURITY.md) [b](docs/architecture.md#planets) [c](#here) [d](https://example.com/) [e](mailto:a@b.c) <a href="LICENSE">f</a>\n\n`<a href="x">`')
    expect(html).toContain(`href="${BLOB}/SECURITY.md"`)
    expect(html).toContain(`href="${BLOB}/docs/architecture.md#planets"`)
    expect(html).toContain(`href="${BLOB}/LICENSE"`)
    expect(html).toContain('href="#here"')
    expect(html).toContain('href="https://example.com/"')
    expect(html).toContain('href="mailto:a@b.c"')
    expect(html).toContain('&lt;a href=&quot;x&quot;&gt;')
  })

  it('collects local images, from HTML and Markdown, once each', () => {
    const { images } = renderReadme('<img src="public/favicon.png">\n\n![s](./docs/s.png) ![s](docs/s.png) ![r](https://example.com/r.png)')
    expect(images).toEqual(['public/favicon.png', 'docs/s.png'])
  })

  it('refuses an image outside the repository', () => {
    expect(() => renderReadme('![x](../secret.png)')).toThrow('outside the repository')
  })

  it('puts the download block under the title, and needs a title', () => {
    expect(insertAfterTitle('<h1>T</h1>\n<p>x</p>', '<div></div>')).toBe('<h1>T</h1>\n<div></div>\n<p>x</p>')
    expect(() => insertAfterTitle('<p>x</p>', '<div></div>')).toThrow('no top-level heading')
  })

  it('builds the real README with working anchors and images', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-site-'))
    try {
      buildSite({ out })
      const page = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
      for (const [, anchor] of page.matchAll(/href="#([^"]*)"/g)) expect(page).toContain(`id="${anchor}"`)
      for (const [, src] of page.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/g)) expect(fs.existsSync(path.join(out, src))).toBe(true)
      expect(page.indexOf('id="download"')).toBeGreaterThan(page.indexOf('</h1>'))
      for (const file of ['style.css', 'release.js', 'public/favicon.png']) expect(fs.existsSync(path.join(out, file))).toBe(true)
    } finally {
      fs.rmSync(out, { recursive: true, force: true })
    }
  })
})
