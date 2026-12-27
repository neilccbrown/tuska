import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { listCiRuns } from '../../electron/forge'
import { CI_PAGE_SIZE, getRepoStats, mapCiRuns } from '../../electron/github'
import { pipelineAsRun } from '../../electron/gitlab'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const raw = (over = {}) => ({ id: 1, name: 'Tests', display_title: 'Change', html_url: 'https://github.com/o/r/actions/runs/1', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: 'abc', created_at: '2026-01-01T00:00:00Z', ...over })

describe('listing CI runs', () => {
  it('maps each status and conclusion to a state', () => {
    const states = [{}, { conclusion: 'failure' }, { conclusion: 'timed_out' }, { conclusion: 'cancelled' }, { conclusion: 'skipped' }, { conclusion: 'neutral' }, { status: 'queued', conclusion: null }, { status: 'in_progress', conclusion: null }]
    expect(mapCiRuns(states.map((s) => raw(s))).map((r) => r.state)).toEqual(['passed', 'failed', 'failed', 'cancelled', 'skipped', 'skipped', 'pending', 'pending'])
  })
  it('skips entries without an id or a web link', () => {
    expect(mapCiRuns([null, raw({ id: undefined }), raw({ html_url: 'javascript:alert(1)' }), raw({ html_url: undefined })])).toEqual([])
  })
  it('keeps the id of a GitLab pipeline', () => {
    expect(mapCiRuns([pipelineAsRun({ id: 9, status: 'failed', ref: 'main', sha: 'abc', web_url: 'https://gitlab.com/g/p/-/pipelines/9' })])[0]).toMatchObject({ id: '9', name: 'Pipeline #9 (main)', state: 'failed' })
  })
  it('asks GitHub for the requested page and says whether there are more', async () => {
    const fetch = vi.fn(async (_url: string) => ({ ok: true, status: 200, json: async () => ({ total_count: CI_PAGE_SIZE * 2 + 1, workflow_runs: [raw()] }) }))
    vi.stubGlobal('fetch', fetch)
    const list = await listCiRuns({ ciUrl: 'https://github.com/o/ci-list.git', page: 2 })
    expect(list).toMatchObject({ forge: 'GitHub', project: 'o/ci-list', hasMore: true, authenticated: false })
    expect(list.runs).toHaveLength(1)
    const url = new URL(fetch.mock.calls[0][0])
    expect(url.pathname).toBe('/repos/o/ci-list/actions/runs')
    expect(url.searchParams.get('page')).toBe('2')
  })
  it('rejects bad requests', async () => {
    for (const bad of [undefined, {}, { ciUrl: ' ' }, { ciUrl: 'https://github.com/o/r', page: 0 }, { ciUrl: 'https://github.com/o/r', page: 1.5 }]) {
      await expect(listCiRuns(bad)).rejects.toThrow()
    }
  })
})

describe('counting queued CI runs', () => {
  it('counts runs held by a concurrency group (pending) or awaiting approval (waiting) as queued', async () => {
    const byStatus: Record<string, any[]> = { queued: [raw({ id: 1, status: 'queued', created_at: new Date().toISOString() })], pending: [raw({ id: 2, status: 'pending', created_at: new Date().toISOString() })], waiting: [raw({ id: 3, status: 'waiting', created_at: new Date().toISOString() })] }
    const fetch = vi.fn(async (url: string) => {
      const runs = byStatus[new URL(url).searchParams.get('status') ?? ''] ?? []
      return { ok: true, status: 200, json: async () => ({ total_count: runs.length, workflow_runs: runs }) }
    })
    vi.stubGlobal('fetch', fetch)
    const stats = await getRepoStats(undefined, 'https://github.com/o/ci-pending.git')
    expect(stats.ciQueued).toBe(3)
    expect(stats.ciRunning).toBe(0)
    expect(stats.ciLive).toHaveLength(3)
  })
})

describe('the latest CI verdict', () => {
  it("follows the default branch's head on the host, so a push shows without any local fetch", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let head = 'a'.repeat(40)
    const failedSha = head
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url)
      const sha = u.searchParams.get('head_sha')
      const body = u.pathname.endsWith('/commits/main') ? { sha: head }
        : u.pathname === '/repos/o/ci-head' ? { default_branch: 'main' }
        : { workflow_runs: sha ? [raw({ head_sha: sha, conclusion: sha === failedSha ? 'failure' : 'success' })] : [] }
      return { ok: true, status: 200, json: async () => body }
    }))
    const verdict = async () => (await getRepoStats(undefined, 'https://github.com/o/ci-head.git')).ciLatest?.state
    expect(await verdict()).toBe('failed')
    head = 'b'.repeat(40)
    vi.setSystemTime(Date.now() + 11_000) // past the window in which identical requests share an answer
    expect(await verdict()).toBe('passed')
  })
})
