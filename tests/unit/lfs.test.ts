import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { cloneRepo, updateCheckout } from '../../electron/agent'
import { planetPath } from '../../electron/planet'
import { git, tmpDir } from './helpers'

/** git-lfs installed and set up for this user, as the clone relies on its global filters. */
const hasLfs = (() => {
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'pipe' })
    return !!execFileSync('git', ['config', '--get', 'filter.lfs.process'], { encoding: 'utf8' }).trim()
  } catch { return false }
})()

// git-lfs, unlike git, cannot read `file://C:\\...`: a Windows path needs forward slashes and a third slash.
const fileUrl = (p: string) => `file://${p.startsWith('/') ? '' : '/'}${p.replaceAll(path.sep, '/')}`

const CONTENT = 'the real contents of a large file\n'
const made: string[] = []
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

describe.skipIf(!hasLfs)('checkouts of a repository using Git LFS', () => {
  let origin: string, root: string, url: string
  beforeEach(() => {
    origin = tmpDir('tuska-lfs-'); root = tmpDir('tuska-lfs-root-'); url = fileUrl(origin)
    made.push(origin, root)
    git(origin, 'init -q')
    git(origin, 'lfs install --local')
    git(origin, 'lfs track *.bin')
    fs.writeFileSync(path.join(origin, 'big.bin'), CONTENT)
    git(origin, 'add -A')
    git(origin, 'commit -qm init')
  })
  const read = (dir: string) => fs.readFileSync(path.join(dir, 'big.bin'), 'utf8')
  const status = (dir: string) => git(dir, 'status --porcelain').toString().trim()
  const loseObjects = () => fs.rmSync(path.join(origin, '.git', 'lfs', 'objects'), { recursive: true })

  it('downloads the large files from the real remote, not the planet', async () => {
    const sat = await cloneRepo(root, 't1', url)
    expect(read(sat)).toBe(CONTENT)
    expect(status(sat)).toBe('')
  })

  it('reports why git-lfs failed and leaves no half-made folder', async () => {
    loseObjects()
    const error = await cloneRepo(root, 't1', url).then(() => '', (e: Error) => e.message)
    expect(error).toMatch(/smudge filter lfs failed/)
    expect(error).toMatch(/Error downloading object/)
    expect(fs.existsSync(path.join(root, path.basename(origin), 't1'))).toBe(false)
  })

  it('can set up with pointer files instead, leaving git status clean', async () => {
    loseObjects()
    const sat = await cloneRepo(root, 't1', url, () => {}, undefined, true)
    expect(read(sat)).toMatch(/^version https:\/\/git-lfs/)
    expect(status(sat)).toBe('')
  })

  const cached = () => {
    const dir = path.join(planetPath(root, url), 'lfs', 'objects')
    return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length : 0
  }

  it('downloads each large file once per project', async () => {
    const first = await cloneRepo(root, 't1', url)
    expect(cached()).toBe(1)
    loseObjects() // nothing left to download from, so the next checkout must use the project's copy
    const second = await cloneRepo(root, 't2', url)
    expect(read(second)).toBe(CONTENT)
    expect(status(second)).toBe('')
    // The checkouts hold their own links, so they do not depend on the planet keeping the files.
    fs.rmSync(path.join(planetPath(root, url), 'lfs'), { recursive: true })
    expect(read(first)).toBe(CONTENT)
    git(second, 'lfs fsck')
  })

  it('caches files added since, when a ready-made checkout is updated', async () => {
    const sat = await cloneRepo(root, 't1', url)
    fs.writeFileSync(path.join(origin, 'more.bin'), 'another large file\n')
    git(origin, 'add -A')
    git(origin, 'commit -qm more')
    await updateCheckout(root, sat, url)
    expect(cached()).toBe(2)
    expect(fs.readFileSync(path.join(sat, 'more.bin'), 'utf8')).toBe('another large file\n')
  })

  it('downloads nothing into the project when set up without large files', async () => {
    await cloneRepo(root, 't1', url, () => {}, undefined, true)
    expect(cached()).toBe(0)
  })

  it('clones an empty repository', async () => {
    const empty = tmpDir('tuska-empty-'); made.push(empty)
    git(empty, 'init -q')
    await expect(cloneRepo(root, 'e1', fileUrl(empty))).resolves.toBeTruthy()
  })
})
