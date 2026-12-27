import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { detectForge, features, forgetHosts, parseRemote, REMEMBER_MS } from '../../electron/detect'
import { getCommitCi, getCommitsCi, getCommitsPrs, getDefaultBranchCi, forgetShared, getRepoStats as getGitLabStats, glGet, pipelineAsRun } from '../../electron/gitlab'
import { getCommitCi as forgeCommitCi, getRepoStats } from '../../electron/forge'
import { gitlabTracker, listIssues, mapGitLabIssues } from '../../electron/issues'
import { classifyCommitRuns, classifyRuns } from '../../electron/github'

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const FULL = 'a'.repeat(40)
const pipe = (id: number, status: string, over: Record<string, unknown> = {}) => ({ id, status, sha: FULL, ref: 'main', source: 'push', created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:05:00Z', web_url: `https://gl.example/g/p/-/pipelines/${id}`, ...over })

/** Answers GitLab API requests from a table of "path?query" prefixes. */
function gitlabApi(routes: Record<string, unknown | ((url: URL) => unknown)>) {
  forgetShared() // each mock starts with no shared answers
  const calls: string[] = []
  const fn = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input))
    const target = decodeURIComponent(url.pathname.replace('/api/v4/', '') + url.search)
    calls.push(target)
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => target.startsWith(k))
    if (!key) return reply(404, { message: '404 Not Found' })
    const v = routes[key]
    return reply(200, typeof v === 'function' ? v(url) : v)
  })
  vi.stubGlobal('fetch', fn)
  return { calls, fn }
}

beforeEach(() => { features.gitlab = true; vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-02T12:00:00Z')); forgetHosts(); forgetShared() })
afterEach(() => { features.gitlab = false; vi.useRealTimers(); vi.unstubAllGlobals() })

describe('parseRemote', () => {
  it.each([
    ['https://gitlab.com/g/p.git', 'https://gitlab.com', 'gitlab.com', 'g/p'],
    ['https://token@git.example.org:8443/a/b/c/d/', 'https://git.example.org:8443', 'git.example.org', 'a/b/c/d'],
    ['http://git.local/a/b', 'http://git.local', 'git.local', 'a/b'],
    ['git@git.example.org:grp/sub/proj.git', 'https://git.example.org', 'git.example.org', 'grp/sub/proj'],
    ['ssh://git@git.example.org:2222/grp/proj.git', 'https://git.example.org', 'git.example.org', 'grp/proj'],
    ['https://GitLab.COM/G/P', 'https://gitlab.com', 'gitlab.com', 'G/P'],
  ])('parses %s', (url, base, host, path) => expect(parseRemote(url)).toEqual({ base, host, path }))
  it.each([
    undefined, '', 'file:///tmp/x', '/tmp/x', 'https://gitlab.com/onlyone', 'https://gitlab.com/a/../b', 'https://gitlab.com/a/b;rm -rf /',
    'https://gitlab.com/a/$(id)', 'https://bad_host!/a/b', 'https://h:99999x/a/b', 'git@h:onlyone', 'https://h/a/./b',
  ])('rejects %j', (url) => expect(parseRemote(url as string | undefined)).toBeUndefined())
})

describe('detectForge', () => {
  it('knows github.com and gitlab.com without asking anyone', async () => {
    const fn = gitlabApi({})
    expect(await detectForge('https://github.com/o/r')).toBe('github')
    expect(await detectForge('git@gitlab.com:g/p.git')).toBe('gitlab')
    expect(fn.fn).not.toHaveBeenCalled()
  })
  it('never probes for local paths or malformed URLs', async () => {
    const fn = gitlabApi({})
    expect(await detectForge('file:///tmp/x')).toBeUndefined()
    expect(await detectForge('not a url')).toBeUndefined()
    expect(await detectForge(undefined)).toBeUndefined()
    expect(fn.fn).not.toHaveBeenCalled()
  })
  it('recognises a self-hosted GitLab that answers 401 to anonymous requests', async () => {
    const fn = vi.fn(async () => reply(401, { message: '401 Unauthorized' }))
    vi.stubGlobal('fetch', fn)
    expect(await detectForge('https://git.example.org/g/p.git')).toBe('gitlab')
    expect(fn).toHaveBeenCalledWith('https://git.example.org/api/v4/version', expect.objectContaining({ redirect: 'manual' }))
  })
  it('recognises an open GitLab that reports its version', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { version: '17.0.0', revision: 'abc' })))
    expect(await detectForge('git@git.example.org:g/p.git')).toBe('gitlab')
  })
  it.each([
    ['a 404', reply(404, { message: 'nope' })],
    ['a different 401', reply(401, { error: 'bad credentials' })],
    ['a 200 that is not GitLab', reply(200, { version: '1.0' })],
    ['a redirect', reply(302, {})],
  ])('does not mistake %s for GitLab', async (_n, r) => {
    vi.stubGlobal('fetch', vi.fn(async () => r))
    expect(await detectForge('https://code.example.org/o/r')).toBeUndefined()
  })
  it('asks once per host, sharing concurrent callers and remembering the answer', async () => {
    const fn = vi.fn(async () => reply(401, { message: '401 Unauthorized' }))
    vi.stubGlobal('fetch', fn)
    await Promise.all([detectForge('https://git.example.org/a/b'), detectForge('https://git.example.org/c/d')])
    await detectForge('git@git.example.org:e/f.git')
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(365 * 24 * 3600_000)
    await detectForge('https://git.example.org/a/b')
    expect(fn).toHaveBeenCalledTimes(1) // a GitLab stays one
  })
  it('asks again after a "no", but only once it has aged', async () => {
    const fn = vi.fn(async () => reply(404, {}))
    vi.stubGlobal('fetch', fn)
    await detectForge('https://code.example.org/o/r')
    await detectForge('https://code.example.org/o/r')
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(REMEMBER_MS.no + 1)
    await detectForge('https://code.example.org/o/r')
    expect(fn).toHaveBeenCalledTimes(2)
  })
  it('retries an unreachable host soon, and picks the GitLab up once it is back', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error('ENOTFOUND'))
      .mockResolvedValue(reply(401, { message: '401 Unauthorized' }))
    vi.stubGlobal('fetch', fn)
    expect(await detectForge('https://vpn.example.org/g/p')).toBeUndefined()
    expect(await detectForge('https://vpn.example.org/g/p')).toBeUndefined() // too soon to retry
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(REMEMBER_MS.unreachable + 1)
    expect(await detectForge('https://vpn.example.org/g/p')).toBe('gitlab')
  })
})

describe('while GitLab support is parked', () => {
  it('recognises nothing as GitLab and never probes a host', async () => {
    features.gitlab = false
    const fn = gitlabApi({})
    expect(await detectForge('https://gitlab.com/g/p')).toBeUndefined()
    expect(await detectForge('https://git.example.org/g/p')).toBeUndefined()
    expect(await detectForge('https://github.com/o/r')).toBe('github')
    expect(await gitlabTracker.supports('https://gitlab.com/g/p')).toBe(false)
    expect(await getRepoStats('https://gitlab.com/g/p', 'https://gitlab.com/g/p')).toEqual({ errors: {}, unsupported: true })
    await expect(listIssues({ repoUrl: 'https://gitlab.com/g/p' })).rejects.toThrow('not supported')
    expect(fn.fn).not.toHaveBeenCalled()
  })
})

describe('pipelines as runs', () => {
  it('maps statuses onto run statuses and conclusions', () => {
    const m = (status: string) => { const r = pipelineAsRun(pipe(1, status)); return [r.status, r.conclusion] }
    expect(m('success')).toEqual(['completed', 'success'])
    expect(m('failed')).toEqual(['completed', 'failure'])
    expect(m('canceled')).toEqual(['completed', 'cancelled'])
    expect(m('skipped')).toEqual(['completed', 'skipped'])
    expect(m('manual')).toEqual(['completed', 'neutral'])
    expect(m('running')).toEqual(['in_progress', null])
    for (const s of ['pending', 'created', 'waiting_for_resource', 'preparing', 'scheduled']) expect(m(s)).toEqual(['queued', null])
  })
  it('names the pipeline and links to it', () => {
    expect(pipelineAsRun(pipe(42, 'failed'))).toMatchObject({ name: 'Pipeline #42 (main)', html_url: 'https://gl.example/g/p/-/pipelines/42' })
  })
  it('lets stuck-run and verdict classification apply', () => {
    const now = Date.parse('2026-12-02T12:00:00Z')
    const old = pipelineAsRun(pipe(1, 'pending', { created_at: '2026-08-01T00:00:00Z' }))
    expect(classifyRuns([old, pipelineAsRun(pipe(2, 'pending', { created_at: '2026-12-02T11:00:00Z' }))], 'queued', now)).toMatchObject({ live: [{ name: 'Pipeline #2', branch: 'main' }], stale: [{ name: 'Pipeline #1 (main)' }] })
    expect(classifyCommitRuns([pipelineAsRun(pipe(1, 'success')), pipelineAsRun(pipe(2, 'failed'))])).toMatchObject({ state: 'failed', failedName: 'Pipeline #2 (main)' })
  })
})

describe('mapGitLabIssues', () => {
  it('maps issues, with coloured or bare labels, and skips malformed ones', () => {
    expect(mapGitLabIssues([
      { iid: 3, title: 'Crash', web_url: 'https://gl/g/p/-/issues/3', state: 'closed', labels: [{ name: 'bug', color: '#d73a4a' }, 'plain', { name: 'odd', color: 'red' }, null], author: { username: 'ann' }, updated_at: '2026-01-02T00:00:00Z', user_notes_count: 4 },
      { title: 'no iid' },
    ])).toEqual([{ id: '3', key: '#3', title: 'Crash', url: 'https://gl/g/p/-/issues/3', state: 'closed', labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'plain', color: undefined }, { name: 'odd', color: undefined }], author: 'ann', updatedAt: '2026-01-02T00:00:00Z', comments: 4 }])
    expect(() => mapGitLabIssues({})).toThrow('Unexpected response from GitLab')
  })
})

describe('GitLab issue tracker', () => {
  it('lists issues of a nested project, asks for plain issues, and says how to sign in', async () => {
    const api = gitlabApi({ 'projects/grp/sub/proj/issues': [{ iid: 1, title: 'One', web_url: 'https://gl/1', state: 'opened', labels: [], updated_at: '2026-01-01T00:00:00Z' }] })
    const r = await listIssues({ repoUrl: 'https://gitlab.com/grp/sub/proj.git', state: 'open', page: 2, search: ' crash ' })
    expect(r).toMatchObject({ tracker: 'gitlab', trackerName: 'GitLab', project: 'grp/sub/proj', authenticated: false, hasMore: false, signInHost: 'https://gitlab.com' })
    expect(r.issues).toHaveLength(1)
    const q = new URL(`https://x/${api.calls[0]}`).searchParams
    expect(Object.fromEntries(q)).toMatchObject({ state: 'opened', issue_type: 'issue', search: 'crash', page: '2', per_page: '30', order_by: 'updated_at' })
  })
  it('passes closed/all through and offers another page after a full one', async () => {
    const full = Array.from({ length: 30 }, (_, i) => ({ iid: i + 1, title: `t${i}`, web_url: `https://gl/${i}`, state: 'closed', labels: [] }))
    const api = gitlabApi({ 'projects/g/p/issues': full })
    const r = await listIssues({ repoUrl: 'https://gitlab.com/g/p', state: 'all' })
    expect(r.hasMore).toBe(true)
    expect(new URL(`https://x/${api.calls[0]}`).searchParams.get('state')).toBe('all')
  })
  it('is chosen for a self-hosted GitLab but not for a host that is not one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).startsWith('https://git.example.org') ? reply(401, { message: '401 Unauthorized' }) : reply(404, {}))))
    expect(await gitlabTracker.supports('https://git.example.org/g/p')).toBe(true)
    expect(await gitlabTracker.supports('https://code.example.org/g/p')).toBe(false)
    expect(await gitlabTracker.supports('file:///tmp/x')).toBe(false)
  })
  it('surfaces the API error, naming the GitLab a sign-in would be for', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(401, { message: '401 Unauthorized' })))
    await expect(listIssues({ repoUrl: 'https://gitlab.com/g/p' })).rejects.toThrow(/401 Unauthorized \(not signed in to https:\/\/gitlab\.com\)/)
  })
})

describe('glGet', () => {
  it('shares identical requests briefly, and does not share failures', async () => {
    const fn = vi.fn(async () => reply(200, { n: 1 }))
    vi.stubGlobal('fetch', fn)
    const repo = { base: 'https://gl.example', host: 'gl.example' }
    await Promise.all([glGet(repo, 'projects/x', { a: '1' }), glGet(repo, 'projects/x', { a: '1' })])
    expect(fn).toHaveBeenCalledTimes(1)
    await glGet(repo, 'projects/x', { a: '2' })
    expect(fn).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(11_000)
    await glGet(repo, 'projects/x', { a: '1' })
    expect(fn).toHaveBeenCalledTimes(3)
    fn.mockResolvedValueOnce(reply(500, { message: 'boom' }))
    await expect(glGet(repo, 'projects/y')).rejects.toThrow('boom')
    await expect(glGet(repo, 'projects/y')).resolves.toEqual({ n: 1 })
  })
})

describe('GitLab status figures', () => {
  const routes = {
    'projects/g/p/issues_statistics': { statistics: { counts: { opened: 7, closed: 2, all: 9 } } },
    'projects/g/p/pipelines?status=pending': [pipe(1, 'pending'), pipe(2, 'pending', { created_at: '2026-08-01T00:00:00Z' })],
    'projects/g/p/pipelines?status=running': [pipe(3, 'running')],
  }
  it('counts issues and live pipelines, setting stale ones aside', async () => {
    gitlabApi(routes)
    const s = await getGitLabStats('https://gitlab.com/g/p', 'https://gitlab.com/g/p')
    expect(s).toMatchObject({ issues: 7, ciQueued: 1, ciRunning: 1, issuesRepo: 'g/p', ciRepo: 'g/p', authenticated: false, errors: {} })
    expect(s.ciStale).toMatchObject([{ name: 'Pipeline #2 (main)', status: 'queued' }])
    expect(s.ciLive).toHaveLength(2)
    expect(s.ciLive).toEqual(expect.arrayContaining([{ name: 'Pipeline #1', status: 'queued', branch: 'main' }, { name: 'Pipeline #3', status: 'in_progress', branch: 'main' }]))
    expect(s.anonymousReason).toMatch(/not signed in to https:\/\/gitlab\.com/)
    expect(s.signInHost).toBe('https://gitlab.com')
  })
  it('reports a failing figure without losing the others', async () => {
    gitlabApi({ ...routes, 'projects/g/p/issues_statistics': {} })
    const s = await getGitLabStats('https://gitlab.com/g/p', 'https://gitlab.com/g/p')
    expect(s.errors.issues).toMatch(/Unexpected response from GitLab/)
    expect(s.ciRunning).toBe(1)
  })
  it('keeps issues and CI apart when they are different projects, and includes the latest commit verdict', async () => {
    gitlabApi({
      ...routes,
      'projects/up/stream/issues_statistics': { statistics: { counts: { opened: 40 } } },
      'projects/g/p': { default_branch: 'main' },
      'projects/g/p/repository/commits/main': { id: FULL },
      [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(9, 'success')],
    })
    const s = await getGitLabStats('https://gitlab.com/up/stream', 'https://gitlab.com/g/p')
    expect(s).toMatchObject({ issues: 40, issuesRepo: 'up/stream', ciRepo: 'g/p', ciLatest: { state: 'passed', runs: 1 } })
  })
})

describe('GitLab commit CI', () => {
  const repo = 'https://gitlab.com/g/p'
  it('is none without pipelines, passed/pending/failed otherwise, and links the failure', async () => {
    gitlabApi({ [`projects/g/p/pipelines?sha=${FULL}`]: [] })
    expect(await getCommitCi(repo, FULL)).toMatchObject({ state: 'none', runs: 0 })
    gitlabApi({ [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(1, 'success'), pipe(2, 'running', { source: 'merge_request_event' })] })
    expect(await getCommitCi(repo, FULL)).toMatchObject({ state: 'pending', pendingRuns: [{ name: 'Pipeline #2 (main)' }] })
    gitlabApi({ [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(1, 'success'), pipe(2, 'skipped'), pipe(3, 'manual')] })
    expect((await getCommitCi(repo, FULL)).state).toBe('passed')
    gitlabApi({
      [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(5, 'failed', { ref: 'feat' })],
      'projects/g/p/pipelines?ref=feat': [pipe(5, 'failed', { ref: 'feat' })],
      'projects/g/p/repository/branches/feat': { commit: { id: FULL } },
    })
    expect(await getCommitCi(repo, FULL)).toMatchObject({ state: 'failed', failedName: 'Pipeline #5 (feat)', failedUrl: 'https://gl.example/g/p/-/pipelines/5' })
  })
  it('expands an abbreviated commit before asking for its pipelines', async () => {
    const api = gitlabApi({ 'projects/g/p/repository/commits/aaaaaaa': { id: FULL }, [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(1, 'success')] })
    expect((await getCommitCi(repo, 'aaaaaaa')).state).toBe('passed')
    expect(api.calls[0]).toBe('projects/g/p/repository/commits/aaaaaaa')
  })
  it('says "none" for a commit the project does not have', async () => {
    gitlabApi({})
    expect((await getCommitCi(repo, 'bbbbbbb')).state).toBe('none')
  })
  it('does not call a pipeline cancelled by a newer push a failure', async () => {
    const newer = 'b'.repeat(40)
    const cancelled = pipe(1, 'canceled', { ref: 'feat' })
    const later = pipe(2, 'running', { ref: 'feat', sha: newer, created_at: '2026-12-02T10:01:00Z' })
    gitlabApi({
      [`projects/g/p/pipelines?sha=${FULL}`]: [cancelled],
      'projects/g/p/pipelines?ref=feat': [later, cancelled],
      'projects/g/p/repository/branches/feat': { commit: { id: newer } },
    })
    expect((await getCommitCi(repo, FULL)).state).toBe('pending')
  })
  it('keeps waiting when the branch moved on but the newer pipeline is not listed yet; a cancel on the current head is real', async () => {
    const cancelled = pipe(1, 'canceled', { ref: 'feat' })
    gitlabApi({
      [`projects/g/p/pipelines?sha=${FULL}`]: [cancelled],
      'projects/g/p/pipelines?ref=feat': [cancelled],
      'projects/g/p/repository/branches/feat': { commit: { id: 'c'.repeat(40) } },
    })
    expect((await getCommitCi(repo, FULL)).state).toBe('pending')
    forgetHosts(); vi.advanceTimersByTime(60_000)
    gitlabApi({
      [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(7, 'canceled', { ref: 'feat' })],
      'projects/g/p/pipelines?ref=feat': [pipe(7, 'canceled', { ref: 'feat' })],
      'projects/g/p/repository/branches/feat': { commit: { id: FULL } },
    })
    expect((await getCommitCi(repo, FULL)).state).toBe('failed')
  })
  it('treats a deleted branch as not having moved on, and skips the branch lookup for merge request refs', async () => {
    const mr = pipe(1, 'failed', { ref: 'refs/merge-requests/4/head' })
    const api = gitlabApi({ [`projects/g/p/pipelines?sha=${FULL}`]: [mr, pipe(2, 'failed', { ref: 'gone' })], 'projects/g/p/pipelines?ref=gone': [] })
    expect((await getCommitCi(repo, FULL)).state).toBe('failed')
    expect(api.calls.some((c) => c.includes('merge-requests') && c.includes('branches'))).toBe(false)
  })
  it('lets a rate limit on the supporting lookups propagate instead of reporting a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('ref=feat') ? reply(429, { message: 'Retry later' }) : reply(200, [pipe(1, 'canceled', { ref: 'feat' })]))))
    await expect(getCommitCi(repo, FULL)).rejects.toThrow('Retry later')
  })
  it('rejects invalid commits and gives every commit an answer', async () => {
    gitlabApi({ [`projects/g/p/pipelines?sha=${FULL}`]: [pipe(1, 'success')] })
    for (const bad of ['', 'xyz', 5, '../../etc', 'a'.repeat(65)]) await expect(getCommitCi(repo, bad)).rejects.toThrow('Invalid commit')
    await expect(getCommitsCi(repo, 'nope')).rejects.toThrow('Invalid commit')
    expect(await getCommitsCi(repo, [FULL, FULL])).toEqual({ [FULL]: expect.objectContaining({ state: 'passed' }) })
  })
})

describe('GitLab default branch CI', () => {
  const repo = 'https://gitlab.com/g/p'
  const head = 'd'.repeat(40)
  const base = (extra: Record<string, unknown> = {}) => ({
    'projects/g/p/repository/commits/main': { id: head },
    [`projects/g/p/pipelines?sha=${head}`]: [pipe(9, 'success', { sha: head })],
    ...extra,
  })
  it('lists the commits the green head contains, by merge base', async () => {
    const api = gitlabApi(base({
      'projects/g/p': { default_branch: 'main' },
      [`projects/g/p/repository/merge_base?refs[]=${FULL}&refs[]=${head}`]: { id: FULL },
      [`projects/g/p/repository/merge_base?refs[]=${'e'.repeat(40)}`]: { id: 'f'.repeat(40) }, // diverged: the base is another commit
    }))
    const r = await getDefaultBranchCi(repo, [FULL, 'e'.repeat(40), '1'.repeat(40)])
    expect(r).toMatchObject({ ci: { state: 'passed' }, contained: [FULL], authenticated: false })
    expect(api.calls.filter((c) => c.includes('merge_base'))).toHaveLength(3) // the unknown commit 404s: not contained
  })
  it('vouches for nothing when the head itself is not green', async () => {
    const api = gitlabApi(base({ 'projects/g/p': { default_branch: 'main' }, [`projects/g/p/pipelines?sha=${head}`]: [pipe(9, 'running', { sha: head })] }))
    const r = await getDefaultBranchCi(repo, [FULL])
    expect(r).toMatchObject({ ci: { state: 'pending' }, contained: [] })
    expect(api.calls.some((c) => c.includes('merge_base'))).toBe(false)
  })
  it('has nothing to say without commits or a project', async () => {
    expect(await getDefaultBranchCi(repo, [])).toBeUndefined()
    expect(await getDefaultBranchCi('file:///tmp/x', [FULL])).toBeUndefined()
    await expect(getDefaultBranchCi(repo, ['zz'])).rejects.toThrow('Invalid commit')
  })
})

describe('forge dispatch', () => {
  it('is "unsupported" when neither side is on a known host, without asking anyone about local paths', async () => {
    const api = gitlabApi({})
    expect(await getRepoStats('file:///tmp/a', 'file:///tmp/b')).toEqual({ errors: {}, unsupported: true })
    expect(api.fn).not.toHaveBeenCalled()
    expect(await getRepoStats(undefined, undefined)).toMatchObject({ unsupported: true })
  })
  it('answers GitLab projects through GitLab, naming the host and linking its pipelines page', async () => {
    gitlabApi({
      'projects/g/p/issues_statistics': { statistics: { counts: { opened: 1 } } },
      'projects/g/p/pipelines?status=pending': [],
      'projects/g/p/pipelines?status=running': [],
    })
    const s = await getRepoStats('https://gitlab.com/g/p', 'https://gitlab.com/g/p')
    expect(s).toMatchObject({ issues: 1, ciQueued: 0, ciRunning: 0, forge: 'GitLab', ciLink: 'https://gitlab.com/g/p/-/pipelines', authenticated: false })
  })
  it('combines issues from one host with CI from another (upstream on GitHub, fork on GitLab)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const url = String(u)
      if (url.startsWith('https://api.github.com/search/issues')) return reply(200, { total_count: 12 })
      if (url.includes('status=')) return reply(200, [])
      return reply(404, {})
    }))
    const s = await getRepoStats('https://github.com/up/stream.git', 'https://gitlab.com/me/fork.git')
    expect(s).toMatchObject({ issues: 12, issuesRepo: 'up/stream', ciRepo: 'me/fork', ciQueued: 0, ciRunning: 0, forge: 'GitHub + GitLab', ciLink: 'https://gitlab.com/me/fork/-/pipelines', authenticated: false })
  })
  it('gives GitHub the GitHub Actions link', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('search/issues') ? reply(200, { total_count: 3 }) : reply(200, { workflow_runs: [] }))))
    expect(await getRepoStats('https://github.com/o/r', 'https://github.com/o/r')).toMatchObject({ forge: 'GitHub', ciLink: 'https://github.com/o/r/actions' })
  })
  it('says there is no CI for hosts it cannot query, and still validates the commit', async () => {
    expect(await forgeCommitCi('file:///tmp/x', FULL)).toEqual({ state: 'none', runs: 0 })
    await expect(forgeCommitCi('file:///tmp/x', 'nope')).rejects.toThrow('Invalid commit')
  })
})

describe('a failure is told apart from "not found" by its status, not its message', () => {
  // Without `glab` every error ends "(not using your GitLab login: the `glab` command was not found)".
  const SHA = 'c'.repeat(40)
  it('a 500 for a commit’s merge requests is an error, but a 404 is just "none"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(500, { message: 'Internal Server Error' })))
    await expect(getCommitsPrs('https://gitlab.com/g/p', [SHA])).rejects.toThrow('Internal Server Error')
    forgetShared()
    vi.stubGlobal('fetch', vi.fn(async () => reply(404, { message: '404 Commit Not Found' })))
    expect(await getCommitsPrs('https://gitlab.com/g/p', [SHA])).toEqual({ [SHA]: null })
  })

  it('a 500 while looking up a commit is an error rather than "no pipelines"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(500, { message: 'Internal Server Error' })))
    await expect(getCommitCi('https://gitlab.com/g/p', 'd'.repeat(40))).rejects.toThrow('Internal Server Error')
  })
})
