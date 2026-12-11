import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { copyTree, findDonor, installKey, killCopies, markInstalled, run, seedFromDonor } from '../../electron/seedInstall'
import { tmpDir } from './helpers'

/** A checkout folder inside `parent` with a package.json, a lockfile and (optionally) an installed node_modules. */
function checkout(parent: string, name: string, opts: { install?: boolean; lock?: string } = {}) {
  const dir = path.join(parent, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","version":"1.0.0"}')
  fs.writeFileSync(path.join(dir, 'package-lock.json'), opts.lock ?? '{"lockfileVersion":3}')
  if (opts.install) {
    fs.mkdirSync(path.join(dir, 'node_modules', 'dep'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1')
    fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), '{"packages":{}}')
    markInstalled(dir, 'npm ci')
  }
  return dir
}
const setMtime = (dir: string, seconds: number) => fs.utimesSync(path.join(dir, 'node_modules'), seconds, seconds)

describe('installKey', () => {
  it('is the same for the same files and command, and differs when any of them differ', () => {
    const parent = tmpDir()
    const a = checkout(parent, 'a'), b = checkout(parent, 'b'), c = checkout(parent, 'c', { lock: '{"lockfileVersion":2}' })
    expect(installKey(a, 'npm ci')).toBe(installKey(b, 'npm ci'))
    expect(installKey(a, 'npm ci')).not.toBe(installKey(a, 'npm ci --ignore-scripts'))
    expect(installKey(a, 'npm ci')).not.toBe(installKey(c, 'npm ci'))
  })
  it('is undefined without a lockfile or package.json', () => {
    const parent = tmpDir()
    const a = checkout(parent, 'a')
    fs.rmSync(path.join(a, 'package-lock.json'))
    expect(installKey(a, 'npm ci')).toBeUndefined()
    expect(installKey(path.join(parent, 'nowhere'), 'npm ci')).toBeUndefined()
  })
})

describe('findDonor', () => {
  it('finds a sibling with an intact install of the same key, but never the checkout itself', () => {
    const parent = tmpDir()
    const donor = checkout(parent, 'donor', { install: true })
    const me = checkout(parent, 'me')
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBe(donor)
    expect(findDonor(donor, installKey(donor, 'npm ci')!)).toBeUndefined()
  })
  it('prefers the most recently used donor', () => {
    const parent = tmpDir()
    const older = checkout(parent, 'older', { install: true }), newer = checkout(parent, 'newer', { install: true })
    const me = checkout(parent, 'me')
    setMtime(older, 1_000); setMtime(newer, 2_000)
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBe(newer)
    setMtime(older, 3_000)
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBe(older)
  })
  it('skips a donor that was changed after its install, falling back to the next', () => {
    const parent = tmpDir()
    const changed = checkout(parent, 'changed', { install: true }), good = checkout(parent, 'good', { install: true })
    const me = checkout(parent, 'me')
    fs.appendFileSync(path.join(changed, 'node_modules', '.package-lock.json'), ' ')
    setMtime(changed, 5_000); setMtime(good, 1_000) // the changed one would be preferred if it counted
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBe(good)
  })
  it('skips a donor made from different files', () => {
    const parent = tmpDir()
    checkout(parent, 'other', { install: true, lock: '{"lockfileVersion":2}' })
    const me = checkout(parent, 'me')
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBeUndefined()
  })
  it('treats a corrupt, empty or half-written marker as no donor', () => {
    const parent = tmpDir()
    const donor = checkout(parent, 'donor', { install: true })
    const me = checkout(parent, 'me')
    const marker = path.join(donor, 'node_modules', '.tuska-install.json')
    for (const text of ['', '{', 'null', '{"key":"x"}', '[]']) {
      fs.writeFileSync(marker, text)
      expect(findDonor(me, installKey(me, 'npm ci')!)).toBeUndefined()
    }
  })
  it('treats a missing hidden lockfile as a changed install', () => {
    const parent = tmpDir()
    const donor = checkout(parent, 'donor', { install: true })
    const me = checkout(parent, 'me')
    fs.rmSync(path.join(donor, 'node_modules', '.package-lock.json'))
    expect(findDonor(me, installKey(me, 'npm ci')!)).toBeUndefined()
  })
  it('copes with a parent folder that cannot be read, and with files among the checkouts', () => {
    const parent = tmpDir()
    fs.writeFileSync(path.join(parent, 'stray.txt'), 'not a checkout')
    const me = checkout(parent, 'me')
    expect(findDonor(me, 'k')).toBeUndefined()
    expect(findDonor(path.join(parent, 'gone', 'me'), 'k')).toBeUndefined()
  })
})

describe('markInstalled', () => {
  it('does nothing, and does not throw, when there is no install to record', () => {
    const parent = tmpDir()
    const me = checkout(parent, 'me')
    expect(() => markInstalled(me, 'npm ci')).not.toThrow()
    expect(fs.existsSync(path.join(me, 'node_modules'))).toBe(false)
    expect(() => markInstalled(path.join(parent, 'nowhere'), 'npm ci')).not.toThrow()
  })
})

describe('copyTree and seedFromDonor', () => {
  it('copies a whole tree, including nested folders and empty files', async () => {
    const parent = tmpDir()
    const from = path.join(parent, 'from'), to = path.join(parent, 'to')
    fs.mkdirSync(path.join(from, 'a', 'b'), { recursive: true })
    fs.writeFileSync(path.join(from, 'a', 'b', 'f.txt'), 'x')
    fs.writeFileSync(path.join(from, 'empty'), '')
    expect(await copyTree(from, to)).toBe(true)
    expect(fs.readFileSync(path.join(to, 'a', 'b', 'f.txt'), 'utf8')).toBe('x')
    expect(fs.existsSync(path.join(to, 'empty'))).toBe(true)
  })
  it('reports failure, rather than throwing, for a source that is not there', async () => {
    const parent = tmpDir()
    expect(await copyTree(path.join(parent, 'missing'), path.join(parent, 'to'))).toBe(false)
  })
  it('clears a half-made node_modules first, then copies the donor’s', async () => {
    const parent = tmpDir()
    const donor = checkout(parent, 'donor', { install: true })
    const me = checkout(parent, 'me')
    fs.mkdirSync(path.join(me, 'node_modules')) // something half there already: it is cleared first
    fs.writeFileSync(path.join(me, 'node_modules', 'stale'), 'x')
    const result = await seedFromDonor(me, 'npm ci', 'npm', true)
    expect(result).toBe(path.basename(donor))
    expect(fs.existsSync(path.join(me, 'node_modules', 'stale'))).toBe(false)
  })
  it('does nothing for a manager other than npm, without a lockfile, or when there is no donor', async () => {
    const parent = tmpDir()
    checkout(parent, 'donor', { install: true })
    const me = checkout(parent, 'me')
    expect(await seedFromDonor(me, 'yarn install', 'yarn', true)).toBeUndefined()
    expect(await seedFromDonor(me, 'npm install', 'npm', false)).toBeUndefined()
    expect(await seedFromDonor(path.join(parent, 'nowhere'), 'npm ci', 'npm', true)).toBeUndefined()
    expect(fs.existsSync(path.join(me, 'node_modules'))).toBe(false)
  })
})

describe('stopping a copy that is still running (the app quitting during a long copy)', () => {
  const sleeper = ['-e', 'setTimeout(() => {}, 60000)']
  it('ends the copy and reports it as not done', async () => {
    const started = Date.now()
    const running = run(process.execPath, sleeper, (c) => c === 0)
    await new Promise((r) => setTimeout(r, 300)) // let it start
    killCopies()
    expect(await running).toBe(false)
    expect(Date.now() - started).toBeLessThan(20_000)
  })
  it('is harmless when nothing is copying', () => {
    expect(() => killCopies()).not.toThrow()
  })
  it('does not count a program that cannot start as success', async () => {
    expect(await run('tuska-no-such-program', [], () => true)).toBe(false)
  })
})
