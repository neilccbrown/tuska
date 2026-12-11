// The download buttons on the website (site/downloads.js) against what the build really produces.
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript build script
import { x64Name } from '../../scripts/artifact-names.mjs'

type Choice = [label: string, system: string, extension: string]
type Asset = { name: string }
const context: { tuskaDownloads?: { platform(ua: string): string | null; downloads: Record<string, Choice[]>; asset(r: { assets: Asset[] }, s: string, e: string): Asset | undefined } } = {}
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../site/downloads.js'), 'utf8'), Object.assign(context, { globalThis: context }))
const { platform, downloads, asset } = context.tuskaDownloads!

// The file names electron-builder.yml asks for, as the release will have them after scripts/artifact-names.mjs.
const config = fs.readFileSync(path.join(__dirname, '../../electron-builder.yml'), 'utf8')
function builtNames(section: 'mac' | 'linux' | 'win', arch: string, exts: string[]) {
  const block = config.match(new RegExp(`^${section}:\\n((?:[ \\t].*\\n|\\n)*)`, 'm'))![1]
  const template = block.match(/artifactName: (.*)/)![1].trim()
  // electron-builder spells x64 as x86_64 for an AppImage and amd64 for a .deb; the hook renames those.
  const spelling: Record<string, string> = { AppImage: 'x86_64', deb: 'amd64' }
  return exts.map((ext) => x64Name(template
    .replace('${productName}', 'Tuska').replace('${version}', '2026.1210.1').replace('${ext}', ext)
    .replace('${arch}', section === 'linux' && arch === 'x64' ? spelling[ext] : arch)))
}

describe('the download buttons', () => {
  const built = [
    ...builtNames('win', 'x64', ['exe']),
    ...builtNames('mac', 'arm64', ['dmg']), ...builtNames('mac', 'x64', ['dmg']),
    ...builtNames('linux', 'x64', ['AppImage', 'deb']),
    'latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'Tuska-2026.1210.1-macos-arm64.dmg.blockmap',
  ]
  const release = { assets: built.map((name) => ({ name })) }

  it('has a file in a real release for every button', () => {
    for (const [system, choices] of Object.entries(downloads)) {
      for (const [, os, ext] of choices) {
        const file = asset(release, os, ext)
        expect(file, `${system} ${ext}: none of ${built.join(', ')}`).toBeDefined()
      }
    }
  })

  it('picks the right file for each button', () => {
    const name = (os: string, ext: string) => asset(release, os, ext)?.name
    expect(name('windows', '.exe')).toBe('Tuska-2026.1210.1-windows-x64-setup.exe')
    expect(name('macos', '.dmg')).toBe('Tuska-2026.1210.1-macos-arm64.dmg')
    expect(name('linux', '.deb')).toBe('Tuska-2026.1210.1-linux-x64.deb')
    expect(name('linux', '.appimage')).toBe('Tuska-2026.1210.1-linux-x64.AppImage')
  })
})

describe('recognising the visitor\'s system from real user agents', () => {
  const agents: Record<string, string[]> = {
    windows: [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    ],
    mac: [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
    ],
    linux: [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      'Mozilla/5.0 (X11; Fedora; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    ],
  }
  for (const [system, list] of Object.entries(agents)) {
    for (const ua of list) it(`${system}: ${ua}`, () => expect(platform(ua)).toBe(system))
  }

  for (const ua of [
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  ]) it(`no system: ${ua}`, () => expect(platform(ua)).toBeNull())
})
