import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { firstPr, getCommitCi, getCommitsCi, getCommitsPrs, getDefaultBranchCi } from '../../electron/github'
import { getCommitsCi as forgeCommitsCi, getDefaultBranchCi as forgeDefaultBranchCi, getCommitsPrs as forgeCommitsPrs } from '../../electron/forge'

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
const run = (over: Record<string, unknown> = {}) => ({
  id: 1, name: 'CI', workflow_id: 7, head_branch: 'main', head_sha: 'a'.repeat(40), status: 'completed', conclusion: 'success', created_at: T(0), updated_at: T(5), ...over,
})
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

type Route = [RegExp, unknown | ((url: URL) => unknown)]
/** Answers GitHub API calls by URL; anything unrouted is a 404. Every test uses its own repository name, as answers are shared briefly. */
function api(routes: Route[]) {
  const seen: URL[] = []
  vi.stubGlobal('fetch', vi.fn(async (u: any) => {
    const url = new URL(String(u))
    seen.push(url)
    for (const [re, body] of routes) if (re.test(url.pathname + url.search)) return { ok: true, status: 200, json: async () => (typeof body === 'function' ? body(url) : body) }
    return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) }
  }))
  return seen
}
afterEach(() => { vi.unstubAllGlobals() })

describe('getCommitCi', () => {
  it('rejects anything that is not a commit id, and reports "none" away from GitHub', async () => {
    await expect(getCommitCi('https://github.com/o/ci-bad', 'not a sha')).rejects.toThrow('Invalid commit')
    await expect(getCommitCi('https://github.com/o/ci-bad', 42)).rejects.toThrow('Invalid commit')
    expect(await getCommitCi('https://example.com/o/r', SHA_A)).toEqual({ state: 'none', runs: 0 })
  })

  it('reports passed runs, and that the lookup was not through the gh login', async () => {
    api([[/actions\/runs/, { workflow_runs: [run()] }]])
    expect(await getCommitCi('https://github.com/o/ci-pass', SHA_A)).toEqual({ state: 'passed', runs: 1, authenticated: false })
  })

  it('refuses an answer that is not a list of runs', async () => {
    api([[/actions\/runs/, { nope: true }]])
    await expect(getCommitCi('https://github.com/o/ci-weird', SHA_A)).rejects.toThrow('Unexpected response from GitHub')
  })

  it('looks at the branch for a cancelled run, and waits when the branch has moved on without a newer run listed', async () => {
    const cancelled = run({ conclusion: 'cancelled' })
    api([
      [/commits\/main$/, { sha: SHA_B }],
      [/actions\/runs\?.*branch=main/, { workflow_runs: [cancelled] }],
      [/actions\/runs/, { workflow_runs: [cancelled] }],
    ])
    expect(await getCommitCi('https://github.com/o/ci-moved', SHA_A)).toMatchObject({ state: 'pending' })
  })

  it('reports a cancellation as failed when the commit is still the branch head', async () => {
    const cancelled = run({ conclusion: 'cancelled' })
    api([
      [/commits\/main$/, { sha: SHA_A }],
      [/actions\/runs\?.*branch=main/, { workflow_runs: [cancelled] }],
      [/actions\/runs/, { workflow_runs: [cancelled] }],
    ])
    expect(await getCommitCi('https://github.com/o/ci-head', SHA_A)).toMatchObject({ state: 'failed', failedName: 'CI' })
  })

  it('lets a failed branch lookup propagate rather than guess', async () => {
    api([[/actions\/runs\?.*head_sha/, { workflow_runs: [run({ conclusion: 'failure' })] }]])
    await expect(getCommitCi('https://github.com/o/ci-ratelimit', SHA_A)).rejects.toThrow()
  })
})

describe('getCommitsCi', () => {
  it('validates its input, and has no CI to see away from GitHub', async () => {
    await expect(getCommitsCi('https://github.com/o/many-bad', ['xyz'])).rejects.toThrow('Invalid commit')
    await expect(getCommitsCi('https://github.com/o/many-bad', 'abc1234')).rejects.toThrow('Invalid commit')
    await expect(getCommitsCi('https://github.com/o/many-bad', Array(201).fill(SHA_A))).rejects.toThrow('Invalid commit')
    expect(await getCommitsCi('https://example.com/o/r', [SHA_A, SHA_A])).toEqual({ [SHA_A]: { state: 'none', runs: 0 } })
  })

  it('answers every commit from one listing when the runs are all there and none failed', async () => {
    const seen = api([[/actions\/runs/, { workflow_runs: [run(), run({ id: 2, head_sha: SHA_B, status: 'in_progress', conclusion: null })] }]])
    const out = await getCommitsCi('https://github.com/o/many-ok', [SHA_A, SHA_B])
    expect(out[SHA_A]).toMatchObject({ state: 'passed', runs: 1 })
    expect(out[SHA_B]).toMatchObject({ state: 'pending', runs: 1 })
    expect(seen).toHaveLength(1)
  })

  it('matches an abbreviated commit id against the runs’ full ones', async () => {
    api([[/actions\/runs/, { workflow_runs: [run()] }]])
    expect((await getCommitsCi('https://github.com/o/many-short', [SHA_A.slice(0, 7)]))[SHA_A.slice(0, 7)]).toMatchObject({ state: 'passed' })
  })

  it('falls back to the per-commit lookup for a commit with no run in the listing, and for one that failed', async () => {
    const seen = api([
      [/actions\/runs\?.*head_sha=b{40}/, { workflow_runs: [] }],
      [/actions\/runs\?.*head_sha=a{40}/, { workflow_runs: [run({ conclusion: 'failure' })] }],
      [/commits\/main$/, { sha: SHA_A }],
      [/actions\/runs\?.*branch=main/, { workflow_runs: [] }],
      [/actions\/runs/, { workflow_runs: [run({ conclusion: 'failure' })] }],
    ])
    const out = await getCommitsCi('https://github.com/o/many-fallback', [SHA_A, SHA_B])
    expect(out[SHA_A]).toMatchObject({ state: 'failed' })
    expect(out[SHA_B]).toMatchObject({ state: 'none', runs: 0 })
    expect(seen.some((u) => u.searchParams.get('head_sha') === SHA_B)).toBe(true)
  })

  it('does not trust a full listing for a commit whose runs may continue past its end', async () => {
    const runs = Array.from({ length: 100 }, (_, i) => run({ id: i, head_sha: i === 99 ? SHA_A : 'c'.repeat(40), created_at: T(100 - i) }))
    const seen = api([
      [/actions\/runs\?.*head_sha/, { workflow_runs: [run()] }],
      [/actions\/runs/, { workflow_runs: runs }],
    ])
    const out = await getCommitsCi('https://github.com/o/many-cutoff', [SHA_A])
    expect(out[SHA_A]).toMatchObject({ state: 'passed' })
    expect(seen.some((u) => u.searchParams.has('head_sha'))).toBe(true)
  })

  it('refuses an answer that is not a list of runs', async () => {
    api([[/actions\/runs/, {}]])
    await expect(getCommitsCi('https://github.com/o/many-weird', [SHA_A])).rejects.toThrow('Unexpected response from GitHub')
  })
})

describe('getDefaultBranchCi', () => {
  const repoRoutes = (head: string): Route[] => [
    [/repos\/o\/[a-z-]+$/, { default_branch: 'trunk' }],
    [/commits\/trunk$/, { sha: head }],
  ]

  it('validates its input and says nothing for a repository that is not on GitHub or an empty list', async () => {
    await expect(getDefaultBranchCi('https://github.com/o/db-bad', ['zz'])).rejects.toThrow('Invalid commit')
    expect(await getDefaultBranchCi('https://example.com/o/r', [SHA_A])).toBeUndefined()
    expect(await getDefaultBranchCi('https://github.com/o/db-empty', [])).toBeUndefined()
  })

  it('lists which commits a green head includes', async () => {
    const seen = api([
      ...repoRoutes(SHA_B),
      [/actions\/runs/, { workflow_runs: [run({ head_sha: SHA_B })] }],
      [new RegExp(`compare/${'a'.repeat(40)}`), { status: 'ahead' }],
      [new RegExp(`compare/${'c'.repeat(40)}`), { status: 'diverged' }],
      [new RegExp(`compare/${'d'.repeat(40)}`), { status: 'identical' }],
    ])
    const out = await getDefaultBranchCi('https://github.com/o/db-green', [SHA_A, 'c'.repeat(40), 'd'.repeat(40), 'e'.repeat(40), SHA_A])
    expect(out?.ci).toMatchObject({ state: 'passed' })
    expect(out?.contained).toEqual([SHA_A, 'd'.repeat(40)]) // diverged and unknown (404) commits are not vouched for, duplicates asked once
    expect(out?.authenticated).toBe(false)
    expect(seen.filter((u) => /compare\/a{40}/.test(u.pathname))).toHaveLength(1)
  })

  it('vouches for nothing, and does not compare, when the head is not green', async () => {
    const seen = api([...repoRoutes(SHA_B), [/actions\/runs/, { workflow_runs: [run({ head_sha: SHA_B, status: 'in_progress', conclusion: null })] }]])
    const out = await getDefaultBranchCi('https://github.com/o/db-pending', [SHA_A])
    expect(out).toMatchObject({ ci: { state: 'pending' }, contained: [] })
    expect(seen.some((u) => /compare/.test(u.pathname))).toBe(false)
  })

  it('refuses answers without a default branch or a head commit', async () => {
    api([[/repos\/o\/db-nobranch$/, {}]])
    await expect(getDefaultBranchCi('https://github.com/o/db-nobranch', [SHA_A])).rejects.toThrow('Unexpected response from GitHub')
    api([[/repos\/o\/db-nohead$/, { default_branch: 'trunk' }], [/commits\/trunk$/, {}]])
    await expect(getDefaultBranchCi('https://github.com/o/db-nohead', [SHA_A])).rejects.toThrow('Unexpected response from GitHub')
  })
})

describe('pull requests for commits', () => {
  it('firstPr keeps the first entry with an https link and a whole number', () => {
    expect(firstPr([{ html_url: 'http://x', number: 1 }, { html_url: 'https://x/pull/2', number: 2.5 }, { html_url: 'https://x/pull/3', number: 3 }], 'html_url', 'number')).toEqual({ url: 'https://x/pull/3', number: 3 })
    expect(firstPr([{ html_url: 'javascript:alert(1)', number: 1 }], 'html_url', 'number')).toBeUndefined()
    expect(firstPr('nope', 'html_url', 'number')).toBeUndefined()
    expect(firstPr([], 'html_url', 'number')).toBeUndefined()
  })

  it('finds each commit’s pull request, or null', async () => {
    api([
      [new RegExp(`commits/${SHA_A}/pulls`), [{ html_url: 'https://github.com/o/pr-ok/pull/7', number: 7 }]],
      [new RegExp(`commits/${SHA_B}/pulls`), []],
    ])
    expect(await getCommitsPrs('https://github.com/o/pr-ok', [SHA_A, SHA_B])).toEqual({ [SHA_A]: { url: 'https://github.com/o/pr-ok/pull/7', number: 7 }, [SHA_B]: null })
  })

  it('treats a commit GitHub does not know as having no pull request', async () => {
    api([]) // 404 for everything
    expect(await getCommitsPrs('https://github.com/o/pr-unknown', [SHA_A])).toEqual({ [SHA_A]: null })
  })

  it('treats a 422 as no pull request too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 422, json: async () => ({ message: 'No commit found for SHA' }) })))
    expect(await getCommitsPrs('https://github.com/o/pr-422', [SHA_A])).toEqual({ [SHA_A]: null })
  })

  it('does not mistake a real failure for "no pull request", even though the message ends by saying `gh` was not found', async () => {
    // Without `gh`, every error reads "(not using your GitHub login: the `gh` command was not found)".
    for (const [status, message] of [[500, 'Server Error'], [403, 'API rate limit exceeded'], [401, 'Bad credentials']] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status, json: async () => ({ message }) })))
      await expect(getCommitsPrs(`https://github.com/o/pr-fail-${status}`, [SHA_B])).rejects.toThrow(message)
    }
  })

  it('has none to see away from GitHub, and validates its input', async () => {
    expect(await getCommitsPrs('https://example.com/o/r', [SHA_A])).toEqual({ [SHA_A]: null })
    await expect(getCommitsPrs('https://github.com/o/pr-bad', ['x'])).rejects.toThrow('Invalid commit')
  })
})

describe('the forge entry points for a repository on no known host', () => {
  it('say there is no CI, no default-branch verdict and no pull request', async () => {
    const url = 'https://example.com/o/r'
    expect(await forgeCommitsCi(url, [SHA_A, SHA_A, SHA_B])).toEqual({ [SHA_A]: { state: 'none', runs: 0 }, [SHA_B]: { state: 'none', runs: 0 } })
    expect(await forgeDefaultBranchCi(url, [SHA_A])).toBeUndefined()
    expect(await forgeCommitsPrs(url, [SHA_A])).toEqual({ [SHA_A]: null })
    await expect(forgeCommitsCi(url, ['bad'])).rejects.toThrow()
  })
})
