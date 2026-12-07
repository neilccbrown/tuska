import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript build script
import renameArtifacts, { x64Name } from '../../scripts/artifact-names.mjs'

describe('release artifact names', () => {
  it('calls 64-bit Linux installers x64', () => {
    expect(x64Name(path.join('release', 'Tuska-2026.1207.1-rc.1-linux-x86_64.AppImage'))).toBe(path.join('release', 'Tuska-2026.1207.1-rc.1-linux-x64.AppImage'))
    expect(x64Name(path.join('release', 'Tuska-2026.1207.1-linux-amd64.deb'))).toBe(path.join('release', 'Tuska-2026.1207.1-linux-x64.deb'))
  })

  it('leaves other artifacts alone', () => {
    for (const name of ['Tuska-1-linux-arm64.deb', 'Tuska-1-linux-x64.deb', 'Tuska-1-macos-arm64.dmg', 'Tuska-1-windows-x64-setup.exe', 'latest-linux.yml']) {
      const file = path.join('release', name)
      expect(x64Name(file)).toBe(file)
    }
  })

  it('renames the built files on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-names-'))
    try {
      const files = ['Tuska-1-linux-amd64.deb', 'Tuska-1-macos-arm64.dmg'].map((n) => path.join(dir, n))
      for (const f of files) fs.writeFileSync(f, '')
      renameArtifacts({ artifactPaths: files })
      expect(fs.readdirSync(dir).sort()).toEqual(['Tuska-1-linux-x64.deb', 'Tuska-1-macos-arm64.dmg'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
