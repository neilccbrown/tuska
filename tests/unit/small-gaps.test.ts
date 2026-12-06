import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { git, makeRepo, tmpDir } from './helpers'

const fakeStorage = (items: Record<string, string> = {}) => ({
  getItem: (k: string) => items[k] ?? null,
  setItem: (k: string, v: string) => { items[k] = v },
})
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('loadFinishTiming', () => {
  it('uses the defaults, then any numbers saved under tuska.ci-timing', async () => {
    const { DEFAULT_FINISH_TIMING, loadFinishTiming } = await import('../../src/model/finish')
    vi.stubGlobal('localStorage', fakeStorage())
    expect(loadFinishTiming()).toEqual(DEFAULT_FINISH_TIMING)
    vi.stubGlobal('localStorage', fakeStorage({ 'tuska.ci-timing': JSON.stringify({ pollMs: 5, noCiGraceMs: 7 }) }))
    expect(loadFinishTiming()).toEqual({ pollMs: 5, noCiGraceMs: 7 })
  })

  it('takes each number separately, and ignores wrong types and damaged JSON', async () => {
    const { DEFAULT_FINISH_TIMING, loadFinishTiming } = await import('../../src/model/finish')
    vi.stubGlobal('localStorage', fakeStorage({ 'tuska.ci-timing': JSON.stringify({ pollMs: 5, noCiGraceMs: '7' }) }))
    expect(loadFinishTiming()).toEqual({ pollMs: 5, noCiGraceMs: DEFAULT_FINISH_TIMING.noCiGraceMs })
    vi.stubGlobal('localStorage', fakeStorage({ 'tuska.ci-timing': '{oops' }))
    expect(loadFinishTiming()).toEqual(DEFAULT_FINISH_TIMING)
    vi.stubGlobal('localStorage', undefined) // storage unavailable altogether
    expect(loadFinishTiming()).toEqual(DEFAULT_FINISH_TIMING)
  })
})

describe('the terminal command setting', () => {
  it('starts from what was saved, and a project’s own value wins even when blank', async () => {
    vi.stubGlobal('localStorage', fakeStorage({ 'tuska.tools': JSON.stringify({ terminalCommand: '  kitty {path} ' }) }))
    const { terminalCommandFor } = await import('../../src/model/settings')
    expect(terminalCommandFor()).toBe('kitty {path}')
    expect(terminalCommandFor({})).toBe('kitty {path}')
    expect(terminalCommandFor({ tools: {} })).toBe('kitty {path}')
    expect(terminalCommandFor({ tools: { terminalCommand: ' alacritty ' } })).toBe('alacritty')
    expect(terminalCommandFor({ tools: { terminalCommand: '' } })).toBe('')
  })

  it('is blank (the system terminal) when nothing usable was saved', async () => {
    vi.stubGlobal('localStorage', fakeStorage({ 'tuska.tools': JSON.stringify({ terminalCommand: 42 }) }))
    expect((await import('../../src/model/settings')).terminalCommandFor()).toBe('')
  })
})

describe('checking for an update over the network', () => {
  it('reads the latest release tag from GitHub, and falls back to the last answer when it cannot', async () => {
    const { checkForUpdate } = await import('../../electron/updates')
    const file = path.join(tmpDir('tuska-upd-'), 'cache.json')
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ tag_name: 'v2099.0101.1' }) }))
    vi.stubGlobal('fetch', fetchMock)
    const t0 = 1_000_000_000_000
    expect(await checkForUpdate(file, '2026.1204.1', t0)).toEqual({ version: '2099.0101.1', url: expect.stringContaining('/releases/tag/v2099.0101.1') })
    expect(String((fetchMock.mock.calls[0] as any[])[0])).toMatch(/^https:\/\/api\.github\.com\/repos\/.+\/releases\/latest$/)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })))
    // A day later GitHub refuses: the remembered answer is still given, and nothing throws.
    expect((await checkForUpdate(file, '2026.1204.1', t0 + 25 * 3600_000))?.version).toBe('2099.0101.1')
    expect(await checkForUpdate(path.join(tmpDir('tuska-upd-'), 'none.json'), '2026.1204.1', t0)).toBeNull()
  })
})

describe('the GitHub issue tracker', () => {
  it('searches the repository’s issues, and says whether there are more pages and whether the login was used', async () => {
    vi.doMock('../../electron/agent', () => ({ resolveBinary: () => undefined }))
    const { githubTracker, PAGE_SIZE } = await import('../../electron/issues')
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ total_count: PAGE_SIZE + 5, items: [{ number: 3, title: 'Broken', html_url: 'https://github.com/o/issue-list/issues/3', state: 'open', labels: [{ name: 'bug', color: 'f00' }, { nope: 1 }], user: { login: 'ann' }, updated_at: '2026-01-01T00:00:00Z', comments: 2 }, { title: 'malformed' }] }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const list = await githubTracker.list({ repoUrl: 'https://github.com/o/issue-list.git', state: 'open', page: 1, search: 'crash' })
    expect(list).toMatchObject({ tracker: 'github', project: 'o/issue-list', hasMore: true, authenticated: false, signIn: 'gh auth login' })
    expect(list.issues).toHaveLength(1)
    expect(list.issues[0]).toMatchObject({ id: '3', key: '#3', title: 'Broken', author: 'ann', comments: 2, labels: [{ name: 'bug', color: 'f00' }] })
    const url = new URL(String((fetchMock.mock.calls[0] as any[])[0]))
    expect(url.pathname).toBe('/search/issues')
    expect(url.searchParams.get('q')).toContain('repo:o/issue-list')
    expect(url.searchParams.get('q')).toContain('crash')
    expect(url.searchParams.get('per_page')).toBe(String(PAGE_SIZE))
    await expect(githubTracker.list({ repoUrl: 'https://example.com/o/r', state: 'open', page: 1, search: '' })).rejects.toThrow('Not a GitHub repository')
    vi.doUnmock('../../electron/agent')
  })
})

describe('selfStatus (dogfood)', () => {
  it('reports when HEAD was committed and how far behind the upstream is', async () => {
    const { selfStatus } = await import('../../electron/dogfood')
    const origin = makeRepo()
    const self = path.join(tmpDir('tuska-self-'), 'self')
    git(origin, `clone -q ${origin} ${self}`)
    let s = await selfStatus(self)
    expect(s.behind).toBe(0)
    expect(Number.isNaN(Date.parse(s.updatedAt))).toBe(false)
    fs.writeFileSync(path.join(origin, 'x.txt'), 'x'); git(origin, 'add -A'); git(origin, 'commit -qm x')
    fs.writeFileSync(path.join(origin, 'y.txt'), 'y'); git(origin, 'add -A'); git(origin, 'commit -qm y')
    s = await selfStatus(self) // fetches first
    expect(s.behind).toBe(2)
  })

  it('has no count when there is no upstream to compare with, and still says when HEAD was made', async () => {
    const { selfStatus } = await import('../../electron/dogfood')
    const s = await selfStatus(makeRepo())
    expect(s.behind).toBeNull()
    expect(Number.isNaN(Date.parse(s.updatedAt))).toBe(false)
  })
})
