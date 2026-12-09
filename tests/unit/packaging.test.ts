import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// What the packaged app needs that no import shows: files run by plain `node` (which cannot read inside the asar archive),
// and files tsc does not build. Miss one and a packaged build breaks where a build from source works.

const builder = fs.readFileSync('electron-builder.yml', 'utf8')
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string>; main: string }

describe('packaged build', () => {
  const plainScripts = fs.readdirSync('electron').filter((f) => f.endsWith('.cjs'))

  it('has the .cjs programs there to check', () => { expect(plainScripts).toEqual(expect.arrayContaining(['port-guard.cjs', 'watchdog.cjs'])) })

  it.each(plainScripts)('copies %s next to the built files', (file) => {
    expect(pkg.scripts['build:electron'], `build:electron must copy electron/${file}`).toContain(`'electron/${file}','dist-electron/${file}'`)
  })

  it.each(plainScripts)('unpacks %s from the archive, which plain node cannot read', (file) => {
    const unpack = /asarUnpack:\n((?:\s+-\s+.+\n)+)/.exec(builder)?.[1] ?? ''
    expect(unpack, `${file} must be listed under asarUnpack`).toContain(`dist-electron/${file}`)
  })

  it('refers to each of them as main.ts does, through the unpacked path', () => {
    const main = fs.readFileSync('electron/main.ts', 'utf8')
    for (const file of plainScripts) {
      if (file === 'port-guard.cjs' || file === 'watchdog.cjs') expect(main).toContain(`'${file}'`)
    }
    expect(main).toMatch(/app\\\.asar\(\[\\\\\/\]\)\/, 'app\.asar\.unpacked\$1'/)
  })

  it('ships the built app and nothing of the tests or their fixtures', () => {
    const files = /files:\n((?:\s+(?:-|#).*\n)+)/.exec(builder)?.[1] ?? ''
    expect(files).toContain('dist/**')
    expect(files).toContain('dist-electron/**')
    expect(files).not.toMatch(/tests|fixtures|fake-/)
    expect(pkg.main).toBe('dist-electron/main.js')
  })

  it('is not built from anything in the tests folder (nothing in the app imports a test file)', () => {
    const offenders: string[] = []
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|vue)$/.test(e.name) && /from '(\.\.\/)+tests\//.test(fs.readFileSync(p, 'utf8'))) offenders.push(p) } }
    for (const dir of ['electron', 'src', 'server']) walk(dir)
    expect(offenders).toEqual([])
  })
})
