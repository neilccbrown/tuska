import { describe, expect, it } from 'vitest'
import { classifyCommitRuns, resolveSuperseded } from '../../electron/github'

const T = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
const run = (over: Record<string, unknown> = {}) => ({
  id: 1, name: 'CI', workflow_id: 7, head_branch: 'feat', head_sha: 'aaa', status: 'completed', conclusion: 'success',
  created_at: T(0), updated_at: T(5), ...over,
})

describe('resolveSuperseded', () => {
  it('leaves successful, skipped, neutral and unfinished runs alone', () => {
    const runs = [run({ conclusion: 'success' }), run({ conclusion: 'skipped' }), run({ conclusion: 'neutral' }), run({ status: 'in_progress', conclusion: null })]
    expect(resolveSuperseded(runs, [run({ head_sha: 'bbb', created_at: T(1) })])).toEqual(runs)
  })

  it('swaps a cancelled run for the later run of the same workflow on the same branch', () => {
    const cancelled = run({ conclusion: 'cancelled' })
    const newer = run({ id: 2, head_sha: 'bbb', created_at: T(2), status: 'in_progress', conclusion: null })
    expect(resolveSuperseded([cancelled], [newer])).toEqual([newer])
  })

  it('follows the most recent later run when there are several', () => {
    const cancelled = run({ conclusion: 'cancelled' })
    const mid = run({ id: 2, head_sha: 'bbb', created_at: T(2) })
    const last = run({ id: 3, head_sha: 'ccc', created_at: T(4) })
    expect(resolveSuperseded([cancelled], [mid, last])).toEqual([last])
  })

  it('ignores later runs of another workflow, another branch, or the same commit', () => {
    const cancelled = run({ conclusion: 'cancelled' })
    const others = [
      run({ id: 2, head_sha: 'bbb', created_at: T(2), workflow_id: 8 }),
      run({ id: 3, head_sha: 'ccc', created_at: T(2), head_branch: 'other' }),
      run({ id: 4, head_sha: 'aaa', created_at: T(2) }),
      run({ id: 5, head_sha: 'ddd', created_at: T(-3) }), // older, not later
    ]
    expect(resolveSuperseded([cancelled], others)).toEqual([cancelled])
  })

  it('treats a failure that ended after a newer run began as superseded, but not one that ended before', () => {
    const newer = run({ id: 2, head_sha: 'bbb', created_at: T(3) })
    const killed = run({ conclusion: 'failure', updated_at: T(5) })
    const real = run({ conclusion: 'failure', updated_at: T(2) })
    expect(resolveSuperseded([killed], [newer])).toEqual([newer])
    expect(resolveSuperseded([real], [newer])).toEqual([real])
  })

  it('keeps waiting on a cancellation when the branch has moved on but the newer run is not listed yet', () => {
    const cancelled = run({ conclusion: 'cancelled' })
    expect(resolveSuperseded([cancelled], [], new Set(['feat']))).toEqual([{ ...cancelled, status: 'queued', conclusion: null }])
    expect(resolveSuperseded([cancelled], [], new Set(['elsewhere']))).toEqual([cancelled])
    expect(resolveSuperseded([cancelled], [])).toEqual([cancelled])
  })

  it('does not hide a genuine failure just because the branch moved on', () => {
    const failed = run({ conclusion: 'failure' })
    expect(resolveSuperseded([failed], [], new Set(['feat']))).toEqual([failed])
  })
})

describe('classifyCommitRuns with superseded runs', () => {
  it('reports a cancelled run as pending while its replacement is running', () => {
    const cancelled = run({ conclusion: 'cancelled' })
    const newer = run({ id: 2, head_sha: 'bbb', created_at: T(2), status: 'in_progress', conclusion: null, html_url: 'https://github.com/o/r/actions/runs/2' })
    expect(classifyCommitRuns([cancelled], [newer])).toEqual({ state: 'pending', runs: 1, pendingRuns: [{ name: 'CI', url: 'https://github.com/o/r/actions/runs/2' }] })
  })

  it('reports a cancelled run as passed once its replacement has passed', () => {
    const newer = run({ id: 2, head_sha: 'bbb', created_at: T(2) })
    expect(classifyCommitRuns([run({ conclusion: 'cancelled' })], [newer])).toEqual({ state: 'passed', runs: 1 })
  })

  it('reports a lone cancellation as failed', () => {
    expect(classifyCommitRuns([run({ conclusion: 'cancelled' })], [])).toMatchObject({ state: 'failed', failedName: 'CI' })
  })
})
