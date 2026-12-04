import { describe, expect, it } from 'vitest'
import { classifyCommitRuns, getCommitCi, getCommitsCi } from '../../electron/github'
import { decideFinish, DEFAULT_FINISH_TIMING } from '../../src/model/finish'

const run = (status: string, conclusion: string | null = null, name = 'ci') => ({ status, conclusion, name })

describe('classifyCommitRuns', () => {
  it('no runs means no CI (yet)', () => expect(classifyCommitRuns([])).toEqual({ state: 'none', runs: 0 }))
  it('is pending while any run has not completed', () => {
    expect(classifyCommitRuns([run('completed', 'success'), run('in_progress')]).state).toBe('pending')
    expect(classifyCommitRuns([run('queued')]).state).toBe('pending')
  })
  it('passes only when every run succeeded (skipped and neutral count as fine)', () => {
    expect(classifyCommitRuns([run('completed', 'success'), run('completed', 'skipped'), run('completed', 'neutral')]).state).toBe('passed')
  })
  it('fails as soon as one run failed, even while others are still going, and names it', () => {
    expect(classifyCommitRuns([run('in_progress'), run('completed', 'failure', 'build')])).toEqual({ state: 'failed', runs: 2, failedName: 'build' })
    for (const c of ['cancelled', 'timed_out', 'startup_failure']) expect(classifyCommitRuns([run('completed', c)]).state).toBe('failed')
  })
})

describe('superseded runs', () => {
  const r = (sha: string, at: string, status: string, conclusion: string | null) => ({ status, conclusion, name: 'CI', workflow_id: 1, head_branch: 'main', head_sha: sha, created_at: at })
  const old = r('a', '2026-01-01T00:00:00Z', 'completed', 'cancelled')
  it('a run cancelled by a newer commit is not a failure; the newer run decides', () => {
    expect(classifyCommitRuns([old], [old, r('b', '2026-01-01T00:01:00Z', 'in_progress', null)]).state).toBe('pending')
    expect(classifyCommitRuns([old], [old, r('b', '2026-01-01T00:01:00Z', 'completed', 'success')]).state).toBe('passed')
    expect(classifyCommitRuns([old], [old, r('b', '2026-01-01T00:01:00Z', 'completed', 'failure')]).state).toBe('failed')
  })
  it('a run that failed after a newer run had started was killed by it, so the newer run decides', () => {
    const killed = { ...r('a', '2026-01-01T00:00:00Z', 'completed', 'failure'), updated_at: '2026-01-01T00:02:00Z' }
    const newer = r('b', '2026-01-01T00:01:00Z', 'in_progress', null)
    expect(classifyCommitRuns([killed], [killed, newer]).state).toBe('pending')
    expect(classifyCommitRuns([{ ...killed, updated_at: '2026-01-01T00:00:30Z' }], [killed, newer]).state).toBe('failed') // failed before the newer run began
  })
  it('a cancelled run with nothing newer is still a failure', () => {
    expect(classifyCommitRuns([old], [old]).state).toBe('failed')
    expect(classifyCommitRuns([old], [old], new Set(['other'])).state).toBe('failed')
    expect(classifyCommitRuns([old], [old, { ...r('b', '2026-01-01T00:01:00Z', 'completed', 'success'), workflow_id: 2 }]).state).toBe('failed')
  })
})

describe('superseded before the newer run is listed', () => {
  const cancelled = { status: 'completed', conclusion: 'cancelled', name: 'CI', workflow_id: 1, head_branch: 'main', head_sha: 'a', created_at: '2026-01-01T00:00:00Z' }
  const ok = { status: 'completed', conclusion: 'success', name: 'Other', workflow_id: 2, head_branch: 'main', head_sha: 'a', created_at: '2026-01-01T00:00:00Z' }
  it('waits when the branch has moved on, even though no newer run is visible yet', () => {
    expect(classifyCommitRuns([ok, cancelled], [ok, cancelled], new Set(['main'])).state).toBe('pending')
  })
})

describe('getCommitCi', () => {
  it('rejects anything that is not a commit id', async () => {
    for (const bad of [undefined, '', 'main', '--help', 'abc', 'g'.repeat(40), 5]) await expect(getCommitCi('https://github.com/a/b.git', bad)).rejects.toThrow('Invalid commit')
  })
  it('reports no CI for a repository that is not on GitHub, without asking anyone', async () => {
    expect(await getCommitCi('file:///tmp/some/repo', 'abcdef1234567')).toEqual({ state: 'none', runs: 0 })
  })
})

describe('getCommitsCi', () => {
  it('rejects anything that is not a list of commit ids', async () => {
    for (const bad of [undefined, 'abcdef1234567', ['main'], ['abcdef1234567', 5]]) await expect(getCommitsCi('https://github.com/a/b.git', bad)).rejects.toThrow('Invalid commit')
  })
  it('reports no CI for each commit of a repository that is not on GitHub, without asking anyone', async () => {
    expect(await getCommitsCi('file:///tmp/some/repo', ['abcdef1234567', 'abcdef1234567', '1234567abcdef'])).toEqual({ abcdef1234567: { state: 'none', runs: 0 }, '1234567abcdef': { state: 'none', runs: 0 } })
  })
})

describe('decideFinish', () => {
  const t = DEFAULT_FINISH_TIMING
  it('archives when CI passed and gives up when it failed, whatever the time', () => {
    expect(decideFinish({ state: 'passed' }, 0, t)).toBe('archive')
    expect(decideFinish({ state: 'failed' }, 0, t)).toBe('fail')
  })
  it('waits while CI is pending, however long', () => expect(decideFinish({ state: 'pending' }, 10 * t.noCiGraceMs, t)).toBe('wait'))
  it('treats "no runs" as no CI only after the grace period', () => {
    expect(decideFinish({ state: 'none' }, t.noCiGraceMs - 1, t)).toBe('wait')
    expect(decideFinish({ state: 'none' }, t.noCiGraceMs, t)).toBe('archive')
  })
})
