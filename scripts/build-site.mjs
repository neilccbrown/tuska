// Builds the GitHub Pages site into dist-site/: README.md rendered as one page, with a download button under the title.
// Run by .github/workflows/pages.yml, or locally with `npm run build:site`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import MarkdownIt from 'markdown-it'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const REPO_URL = 'https://github.com/neilccbrown/tuska'
const ICON = 'public/favicon.png'

/** GitHub's heading anchors, so the README's own `#section` links keep working. */
export function slugger() {
  const used = new Set()
  return (text) => {
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
    let slug = base
    for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`
    used.add(slug)
    return slug
  }
}

function render(markdown) {
  // html: the README is our own, and uses <img> tags.
  const md = new MarkdownIt({ html: true })
  const slug = slugger()
  md.core.ruler.push('heading_ids', (state) => {
    state.tokens.forEach((token, i) => {
      if (token.type !== 'heading_open') return
      const text = state.tokens[i + 1].children.filter((c) => c.type === 'text' || c.type === 'code_inline').map((c) => c.content).join('')
      token.attrSet('id', slug(text))
    })
  })
  return md.render(markdown)
}

const isRelative = (url) => !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)

/**
 * The README as HTML for the site. Relative links point back at the file on GitHub; relative images stay relative and are
 * listed in `images`, to be copied alongside the page.
 */
export function renderReadme(markdown) {
  const images = new Set()
  const html = render(markdown)
    .replace(/(<a\b[^>]*?\shref=")([^"]*)"/g, (whole, before, url) =>
      isRelative(url) ? `${before}${new URL(url.replace(/^\/+/, ''), `${REPO_URL}/blob/main/`)}"` : whole)
    .replace(/(<img\b[^>]*?\ssrc=")([^"]*)"/g, (whole, before, url) => {
      if (!isRelative(url)) return whole
      const file = path.posix.normalize(url.replace(/^\/+/, ''))
      if (file.startsWith('..')) throw new Error(`Image outside the repository: ${url}`)
      images.add(decodeURIComponent(file))
      return `${before}${file}"`
    })
  return { html, images: [...images] }
}

/** Puts `block` straight after the page title. */
export function insertAfterTitle(html, block) {
  const end = html.indexOf('</h1>')
  if (end < 0) throw new Error('README.md has no top-level heading to put the download button under')
  const at = end + '</h1>'.length
  return `${html.slice(0, at)}\n${block}${html.slice(at)}`
}

export function buildSite({ root = ROOT, out = path.join(root, 'dist-site') } = {}) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  const { html, images } = renderReadme(read('README.md'))
  const content = insertAfterTitle(html, read('site/download.html'))
  const page = read('site/template.html').replace('{{content}}', () => content)

  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'index.html'), page)
  for (const file of ['site/style.css', 'site/downloads.js', 'site/release.js']) fs.copyFileSync(path.join(root, file), path.join(out, path.basename(file)))
  for (const file of new Set([...images, ICON])) {
    fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true })
    fs.copyFileSync(path.join(root, file), path.join(out, file))
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Site built in ${buildSite()}`)
