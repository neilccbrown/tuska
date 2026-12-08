import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { cloneRepo, readProjectFile, validateCheckout } from '../../electron/agent'
import { listCheckoutFiles, readCheckoutFile, resolveInCheckout, searchCheckoutContent, writeCheckoutFile } from '../../electron/files'
import { ensurePlanet, MAX_FILE_BYTES, planetPath } from '../../electron/planet'
import { git, makeRepo, tmpDir } from './helpers'

const made: string[] = []
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

let origin: string, root: string, url: string, sat: string
beforeEach(async () => {
  origin = makeRepo(); root = tmpDir('tuska-files-'); url = `file://${origin}`
  made.push(origin, root)
  fs.mkdirSync(path.join(origin, 'src'), { recursive: true })
  fs.writeFileSync(path.join(origin, 'src/a.txt'), 'one\ntwo\n')
  fs.writeFileSync(path.join(origin, 'bin.dat'), Buffer.from([0, 1, 2]))
  git(origin, 'add -A'); git(origin, 'commit -qm files')
  sat = await cloneRepo(root, 't1', url)
})

describe('files in a checkout', () => {
  it('lists tracked and new files but not ignored or deleted ones', async () => {
    fs.writeFileSync(path.join(sat, '.gitignore'), 'ignored.txt\n')
    fs.writeFileSync(path.join(sat, 'ignored.txt'), 'x'); fs.writeFileSync(path.join(sat, 'new.txt'), 'x')
    fs.rmSync(path.join(sat, 'src/a.txt'))
    const files = await listCheckoutFiles(sat)
    expect(files).toContain('new.txt')
    expect(files).toContain('README.md')
    expect(files).not.toContain('ignored.txt')
    expect(files).not.toContain('src/a.txt')
    expect(files.some((f) => f.startsWith('.git/'))).toBe(false)
  })

  it('reads text with a version, and reports binary files', () => {
    const r = readCheckoutFile(sat, 'src/a.txt')
    expect(r).toMatchObject({ kind: 'text', text: 'one\ntwo\n' })
    expect(readCheckoutFile(sat, 'bin.dat')).toEqual({ kind: 'binary' })
  })

  it('reports files over the size limit without reading them in', () => {
    fs.writeFileSync(path.join(sat, 'big.txt'), 'x'.repeat(MAX_FILE_BYTES + 1))
    expect(readCheckoutFile(sat, 'big.txt')).toEqual({ kind: 'large', size: MAX_FILE_BYTES + 1 })
  })

  it('saves over the file in place, and the checkout then shows it as modified', () => {
    const before = readCheckoutFile(sat, 'src/a.txt')
    if (before.kind !== 'text') throw new Error('expected text')
    const w = writeCheckoutFile(sat, 'src/a.txt', 'one\nTWO\nthree\n', before.version)
    expect(w.ok).toBe(true)
    expect(fs.readFileSync(path.join(sat, 'src/a.txt'), 'utf8')).toBe('one\nTWO\nthree\n')
    expect(git(sat, 'status --porcelain').toString()).toContain('src/a.txt')
    // The new version lets a second save go through.
    expect(writeCheckoutFile(sat, 'src/a.txt', 'again\n', (w as { version: string }).version).ok).toBe(true)
  })

  it('refuses to overwrite a file that changed on disk since it was opened, unless forced', () => {
    const before = readCheckoutFile(sat, 'src/a.txt')
    if (before.kind !== 'text') throw new Error('expected text')
    fs.writeFileSync(path.join(sat, 'src/a.txt'), 'the agent was here\n')
    expect(writeCheckoutFile(sat, 'src/a.txt', 'mine\n', before.version)).toEqual({ ok: false, conflict: true })
    expect(fs.readFileSync(path.join(sat, 'src/a.txt'), 'utf8')).toBe('the agent was here\n')
    expect(writeCheckoutFile(sat, 'src/a.txt', 'mine\n', before.version, true).ok).toBe(true)
    expect(fs.readFileSync(path.join(sat, 'src/a.txt'), 'utf8')).toBe('mine\n')
  })

  it.skipIf(process.platform === 'win32')('keeps the file permissions when saving', () => {
    fs.chmodSync(path.join(sat, 'src/a.txt'), 0o755)
    const before = readCheckoutFile(sat, 'src/a.txt')
    if (before.kind !== 'text') throw new Error('expected text')
    writeCheckoutFile(sat, 'src/a.txt', 'x\n', before.version)
    expect(fs.statSync(path.join(sat, 'src/a.txt')).mode & 0o777).toBe(0o755)
  })

  it('searches the working copy, including edits and new files that are not committed', async () => {
    fs.writeFileSync(path.join(sat, 'src/a.txt'), 'one\nedited needle\n')
    fs.writeFileSync(path.join(sat, 'fresh.txt'), 'needle too\n')
    const r = await searchCheckoutContent(sat, 'needle', true)
    expect(r.matches.map((m) => `${m.path}:${m.line}`).sort()).toEqual(['fresh.txt:1', 'src/a.txt:2'])
  })
})

describe('what a path may refer to', () => {
  it('refuses absolute paths, .., the .git folder, and missing or non-file paths', () => {
    for (const bad of ['/etc/passwd', '../outside.txt', 'src/../../x', '.git/config', '', 'src/a.txt\0', 'src']) {
      expect(() => resolveInCheckout(sat, bad), bad).toThrow()
    }
    expect(() => resolveInCheckout(sat, 'missing.txt')).toThrow('No such file')
    expect(() => resolveInCheckout(sat, 42)).toThrow('Invalid file path')
  })

  it('refuses a symlink that leads out of the checkout', () => {
    const secret = path.join(tmpDir('tuska-secret-'), 's.txt'); made.push(path.dirname(secret))
    fs.writeFileSync(secret, 'secret')
    fs.symlinkSync(secret, path.join(sat, 'link.txt'))
    expect(() => readCheckoutFile(sat, 'link.txt')).toThrow('outside the checkout')
    expect(() => writeCheckoutFile(sat, 'link.txt', 'x', 'v', true)).toThrow('outside the checkout')
    expect(fs.readFileSync(secret, 'utf8')).toBe('secret')
  })

  it('never lets the planet be treated as a checkout, so it cannot be written to', async () => {
    const planet = await ensurePlanet(root, url)
    expect(planet).toBe(planetPath(root, url))
    expect(() => validateCheckout(root, planet)).toThrow('Checkout not found')
  })
})

describe('reading from the planet', () => {
  it('reads a committed file read-only, and refuses odd paths', async () => {
    await ensurePlanet(root, url)
    expect(await readProjectFile(root, url, 'src/a.txt')).toMatchObject({ kind: 'text', text: 'one\ntwo\n' })
    expect(await readProjectFile(root, url, 'bin.dat')).toEqual({ kind: 'binary' })
    await expect(readProjectFile(root, url, 'nope.txt')).rejects.toThrow()
    await expect(readProjectFile(root, url, '../x')).rejects.toThrow('Invalid file path')
  })

  it('does not see edits made in a checkout', async () => {
    await ensurePlanet(root, url)
    fs.writeFileSync(path.join(sat, 'src/a.txt'), 'changed in the checkout\n')
    expect(await readProjectFile(root, url, 'src/a.txt')).toMatchObject({ text: 'one\ntwo\n' })
  })
})
