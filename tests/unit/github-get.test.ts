import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { ghGet, ghPost } from '../../electron/github'
import { glPost } from '../../electron/gitlab'

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

describe('ghGet without the gh CLI', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('shares one request between identical concurrent and near-simultaneous callers', async () => {
    const fetchMock = vi.fn(async () => ok({ n: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    const via = { gh: true, why: undefined as string | undefined }
    const [a, b] = await Promise.all([ghGet('repos/o/share/actions/runs', { head_sha: 'abc' }), ghGet('repos/o/share/actions/runs', { head_sha: 'abc' }, via)])
    expect(a).toEqual({ n: 1 })
    expect(b).toEqual({ n: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(via.gh).toBe(false)
    expect(via.why).toMatch(/`gh` command was not found/)
    await ghGet('repos/o/share/actions/runs', { head_sha: 'abc' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await ghGet('repos/o/share/actions/runs', { head_sha: 'def' }) // a different commit is a different request
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('asks again once the shared answer is old', async () => {
    const fetchMock = vi.fn(async () => ok({}))
    vi.stubGlobal('fetch', fetchMock)
    await ghGet('repos/o/old/actions/runs', {})
    vi.advanceTimersByTime(11_000)
    await ghGet('repos/o/old/actions/runs', {})
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not share a failure, and says why the login was not used', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ message: 'API rate limit exceeded for 1.2.3.4.' }) }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(ghGet('repos/o/fail/actions/runs', {})).rejects.toThrow(/API rate limit exceeded.*not using your GitHub login: the `gh` command was not found/)
    await expect(ghGet('repos/o/fail/actions/runs', {})).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('ghPost', () => {
  it('needs the gh CLI: it writes on the user\'s behalf, so there is no anonymous fallback', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(ghPost('repos/o/r/pulls/1/reviews', { body: 'x' })).rejects.toThrow(/`gh` was not found/)
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('glPost', () => {
  it('needs the glab CLI and names the host to sign in to: the in-app sign-in is read-only', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(glPost({ host: 'git.example.org' }, 'projects/1/merge_requests/2/draft_notes', { note: 'x' })).rejects.toThrow(/glab auth login --hostname git\.example\.org/)
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
