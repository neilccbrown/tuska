import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveClaude } from '../../electron/backends/claude'
import { desktopClaude, resolveBinary } from '../../electron/bin'
import { tmpDir } from './helpers'

function put(root: string, rel: string): string {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, '')
  return p
}

describe('desktopClaude', () => {
  const mac = 'Library/Application Support/Claude/claude-code'

  it('picks the newest version on macOS, comparing numbers rather than text', () => {
    const home = tmpDir('tuska-desk-')
    put(home, `${mac}/2.1.99/abc/claude.app/Contents/MacOS/claude`)
    const newest = put(home, `${mac}/2.1.335/def/claude.app/Contents/MacOS/claude`)
    put(home, `${mac}/2.1.400/partial-download/.keep`)
    expect(desktopClaude('darwin', home, {})).toBe(newest)
  })

  it('finds the Windows copy, with or without a build-id folder', () => {
    const home = tmpDir('tuska-desk-')
    const env = { APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local') }
    const flat = put(home, 'roaming/Claude/claude-code/2.1.1/claude.exe')
    expect(desktopClaude('win32', home, env)).toBe(flat)
    const nested = put(home, 'roaming/Claude/claude-code/2.1.2/abc/claude.exe')
    expect(desktopClaude('win32', home, env)).toBe(nested)
  })

  it('finds the copy belonging to the Windows Store build', () => {
    const home = tmpDir('tuska-desk-')
    const store = put(home, 'AppData/Local/Packages/Claude_xyz/LocalCache/Roaming/Claude/claude-code/2.1.3/claude.exe')
    expect(desktopClaude('win32', home, {})).toBe(store)
  })

  it('finds nothing without the desktop app, or on Linux', () => {
    const home = tmpDir('tuska-desk-')
    expect(desktopClaude('darwin', home, {})).toBeUndefined()
    expect(desktopClaude('win32', home, {})).toBeUndefined()
    expect(desktopClaude('linux', home, {})).toBeUndefined()
  })
})

describe('the desktop app alias on Windows', () => {
  const platform = process.platform
  const asWindows = () => Object.defineProperty(process, 'platform', { value: 'win32' })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.unstubAllEnvs()
  })

  it('is passed over for a real CLI later on PATH', () => {
    const root = tmpDir('tuska-alias-')
    const alias = put(root, 'Microsoft/WindowsApps/claude.exe')
    const real = put(root, 'cli/claude.exe')
    vi.stubEnv('PATH', [path.dirname(alias), path.dirname(real)].join(path.delimiter))
    asWindows()
    expect(resolveBinary('claude')).toBe(real)
  })

  it('is not reached through a bare command name when nothing else is installed', () => {
    const root = tmpDir('tuska-alias-')
    const alias = put(root, 'Microsoft/WindowsApps/claude.exe')
    vi.stubEnv('PATH', path.dirname(alias))
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root) // what the home folder comes from on Windows
    vi.stubEnv('APPDATA', path.join(root, 'roaming'))
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'local'))
    vi.stubEnv('CLAUDE_BIN', undefined)
    asWindows()
    expect(resolveClaude()).toBe(path.join(root, '.local', 'bin', 'claude.exe'))
  })
})
