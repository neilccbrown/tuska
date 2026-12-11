// The project website (scripts/build-site.mjs), with GitHub's API faked: nothing here touches the network.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
// @ts-expect-error plain JavaScript build script
import { buildSite } from '../../scripts/build-site.mjs'

const SITE = 'http://site.test/tuska/' // a sub-path, as on GitHub Pages
const RELEASES = 'https://github.com/neilccbrown/tuska/releases'
let out: string

test.beforeAll(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-site-'))
  buildSite({ out })
})
test.afterAll(() => fs.rmSync(out, { recursive: true, force: true }))

const release = (tag: string, date: string, extra: object = {}) =>
  ({ tag_name: tag, published_at: date, html_url: `${RELEASES}/tag/${tag}`, prerelease: false, draft: false, ...extra })

type Reply = { status?: number; json?: unknown }

async function open(page: Page, latest: Reply, list: Reply = { json: [] }, now = '2027-01-01T12:00:00Z') {
  await page.clock.setFixedTime(new Date(now))
  await page.route('http://site.test/**', (route) => {
    const file = new URL(route.request().url()).pathname.replace('/tuska/', '') || 'index.html'
    return route.fulfill({ path: path.join(out, file) })
  })
  await page.route('https://api.github.com/**', (route) => {
    const reply = new URL(route.request().url()).pathname.endsWith('/latest') ? latest : list
    return route.fulfill({ status: reply.status ?? 200, json: reply.json ?? {}, headers: { 'access-control-allow-origin': '*' } })
  })
  const answered = page.waitForResponse((r) => r.url().startsWith('https://api.github.com/'))
  await page.goto(SITE)
  await answered
}

const button = (page: Page) => page.getByRole('link', { name: 'Download Tuska' })
const info = (page: Page) => page.locator('#release-info')

test('shows the README with a button for the latest full release', async ({ page }) => {
  await open(page, { json: release('v2026.1210.1', '2026-12-10T12:00:00Z') })
  await expect(page.getByRole('heading', { level: 1, name: 'Tuska' })).toBeVisible()
  await expect(button(page)).toHaveAttribute('href', `${RELEASES}/tag/v2026.1210.1`)
  await expect(info(page)).toHaveText('Version 2026.1210.1, released 10 December 2026')
  await expect.poll(() => page.locator('img').evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
})

test('shows the newest pre-release while there is no full release', async ({ page }) => {
  await open(page, { status: 404 }, { json: [
    release('v2026.1206.1-rc.1', '2026-12-06T12:00:00Z', { prerelease: true }),
    release('v2026.1207.1-rc.2', '2026-12-07T12:00:00Z', { prerelease: true }),
    release('v2026.1208.1-rc.1', '2026-12-08T12:00:00Z', { prerelease: true, draft: true }),
  ] })
  await expect(info(page)).toHaveText('Version 2026.1207.1-rc.2 (pre-release), released 7 December 2026')
  await expect(button(page)).toHaveAttribute('href', `${RELEASES}/tag/v2026.1207.1-rc.2`)
})

for (const [name, latest, list] of [
  ['there are no releases', { status: 404 }, { json: [] }],
  ['GitHub rate-limits the visitor', { status: 403 }, { json: [] }],
  ['the list cannot be fetched', { status: 404 }, { status: 500 }],
] as const) {
  test(`the button still goes to the releases page when ${name}`, async ({ page }) => {
    await open(page, latest, list)
    await expect(button(page)).toHaveAttribute('href', RELEASES)
    await expect(info(page)).toBeEmpty()
  })
}

for (const [published, expected] of [
  ['2026-12-10T12:00:30Z', 'just now'], // published "in the future": the visitor's clock is behind
  ['2026-12-10T11:59:30Z', 'just now'],
  ['2026-12-10T11:59:00Z', '1 minute ago'],
  ['2026-12-10T10:00:00Z', '2 hours ago'],
  ['2026-12-09T11:00:00Z', '1 day ago'],
  ['2026-12-07T12:00:00Z', '3 days ago'],
  ['2026-12-03T12:00:01Z', '6 days ago'],
  ['2026-12-03T12:00:00Z', '3 December 2026'],
] as const) {
  test(`a release published at ${published} reads as "${expected}"`, async ({ page }) => {
    await open(page, { json: release('v1', published) }, undefined, '2026-12-10T12:00:00Z')
    await expect(info(page)).toHaveText(`Version 1, released ${expected}`)
  })
}

for (const width of [1280, 360]) {
  test(`the title is centred, with the icon clear of it at the top left, ${width}px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await open(page, { status: 404 })
    const title = await page.evaluate(() => {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector('h1')!)
      return range.getBoundingClientRect().toJSON()
    })
    const icon = (await page.locator('main > img[align="left"]').boundingBox())!
    const main = (await page.locator('main').boundingBox())!
    expect(Math.abs(title.x + title.width / 2 - (main.x + main.width / 2))).toBeLessThan(1)
    expect(icon.x - main.x).toBeLessThan(30)
    expect(icon.x + icon.width).toBeLessThan(title.x)
    expect((await button(page).boundingBox())!.y).toBeGreaterThan(icon.y + icon.height)
  })
}

const UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
}
const DL = 'https://github.com/neilccbrown/tuska/releases/download/v1'
const assets = [
  'Tuska-1-macos-x64.dmg', 'Tuska-1-macos-arm64.dmg', 'Tuska-1-windows-x64-setup.exe',
  'Tuska-1-linux-x64.AppImage', 'Tuska-1-linux-x64.deb', 'latest.yml',
].map((name) => ({ name, browser_download_url: `${DL}/${name}` }))
const withAssets = { json: release('v1', '2026-12-10T12:00:00Z', { assets }) }
const second = (page: Page) => page.locator('#download-second')
const note = (page: Page) => page.locator('#download-note')

test.describe('on Windows', () => {
  test.use({ userAgent: UA.windows })
  test('offers the Windows installer, with no warning', async ({ page }) => {
    await open(page, withAssets)
    await expect(page.getByRole('link', { name: 'Download for Windows' })).toHaveAttribute('href', `${DL}/Tuska-1-windows-x64-setup.exe`)
    await expect(second(page)).toBeHidden()
    await expect(note(page)).toBeHidden()
  })
})

test.describe('on a Mac', () => {
  test.use({ userAgent: UA.mac })
  test('offers the Apple Silicon dmg, and warns that it is unsigned, linking to the release', async ({ page }) => {
    await open(page, withAssets)
    await expect(page.getByRole('link', { name: 'Download for macOS' })).toHaveAttribute('href', `${DL}/Tuska-1-macos-arm64.dmg`)
    await expect(second(page)).toBeHidden()
    await expect(note(page)).toHaveText('The macOS build is currently unsigned so you will need to follow some extra steps to run it.')
    await expect(note(page).getByRole('link', { name: 'follow some extra steps' })).toHaveAttribute('href', `${RELEASES}/tag/v1`)
  })
  test('shows no warning when the release has no dmg', async ({ page }) => {
    await open(page, { json: release('v1', '2026-12-10T12:00:00Z', { assets: assets.filter((a) => !a.name.endsWith('.dmg')) }) })
    await expect(button(page)).toHaveAttribute('href', `${RELEASES}/tag/v1`)
    await expect(note(page)).toBeHidden()
  })
})

test.describe('on Linux', () => {
  test.use({ userAgent: UA.linux })
  test('offers both the .deb and the AppImage, with no warning', async ({ page }) => {
    await open(page, withAssets)
    await expect(page.getByRole('link', { name: 'Download for Linux (.deb)' })).toHaveAttribute('href', `${DL}/Tuska-1-linux-x64.deb`)
    await expect(page.getByRole('link', { name: 'Download for Linux (AppImage)' })).toHaveAttribute('href', `${DL}/Tuska-1-linux-x64.AppImage`)
    await expect(note(page)).toBeHidden()
  })
})

for (const [name, userAgent] of [['Android', UA.android], ['an iPhone', UA.iphone]] as const) {
  test.describe(`on ${name}`, () => {
    test.use({ userAgent })
    test('keeps the button going to the release page', async ({ page }) => {
      await open(page, withAssets)
      await expect(button(page)).toHaveAttribute('href', `${RELEASES}/tag/v1`)
      await expect(second(page)).toBeHidden()
      await expect(note(page)).toBeHidden()
    })
  })
}
