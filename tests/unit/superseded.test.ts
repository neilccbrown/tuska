import { describe, expect, it } from 'vitest'
import { cancelKey, classifyCommitRuns, resolveSuperseded } from '../../electron/github'
import { cancelsInProgress } from '../../electron/workflowConcurrency'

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

  it('keeps a failure as real when the workflow is seen letting overlapping runs finish', () => {
    const failed = run({ conclusion: 'failure', updated_at: T(5) })
    const newer = run({ id: 2, head_sha: 'bbb', created_at: T(3) })
    // An earlier pair on the same workflow and branch: the older run passed although the newer one started before it ended.
    const olderPassed = run({ id: 8, head_sha: 'x1', created_at: T(-20), updated_at: T(-10) })
    const olderNewer = run({ id: 9, head_sha: 'x2', created_at: T(-15), updated_at: T(-8) })
    expect(resolveSuperseded([failed], [newer, olderPassed, olderNewer])).toEqual([failed])
    // A cancellation is still taken as the newer run's doing.
    const cancelled = run({ conclusion: 'cancelled' })
    expect(resolveSuperseded([cancelled], [newer, olderPassed, olderNewer])).toEqual([newer])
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

describe('resolveSuperseded with the newer run\'s workflow file', () => {
  const failed = run({ conclusion: 'failure', updated_at: T(5) })
  const newer = run({ id: 2, head_sha: 'bbb', created_at: T(3), path: '.github/workflows/ci.yml' })
  const key = cancelKey(newer)

  it('keeps the failure when the file says it does not cancel, whatever the history', () => {
    expect(resolveSuperseded([failed], [newer], new Set(), new Map([[key, false]]))).toEqual([failed])
  })

  it('follows the newer run when the file says it cancels, even with overlapping passes in the history', () => {
    const olderPassed = run({ id: 8, head_sha: 'x1', created_at: T(-20), updated_at: T(-10) })
    const olderNewer = run({ id: 9, head_sha: 'x2', created_at: T(-15), updated_at: T(-8) })
    expect(resolveSuperseded([failed], [newer, olderPassed, olderNewer], new Set(), new Map([[key, true]]))).toEqual([newer])
  })

  it('guesses from the history when the file could not be read', () => {
    expect(resolveSuperseded([failed], [newer], new Set(), new Map([[key, undefined]]))).toEqual([newer])
  })
})

describe('cancelsInProgress', () => {
  it('reads plain settings', () => {
    expect(cancelsInProgress('on: push\nconcurrency:\n  group: ci-${{ github.ref }}\n  cancel-in-progress: true\njobs: {}\n')).toBe(true)
    expect(cancelsInProgress('concurrency:\n  group: x\n  cancel-in-progress: false # keep\n')).toBe(false)
    expect(cancelsInProgress('concurrency: { group: x, cancel-in-progress: true }\n')).toBe(true)
  })
  it('treats no concurrency, or a bare group, as not cancelling', () => {
    expect(cancelsInProgress('on: push\njobs:\n  a:\n    runs-on: x\n')).toBe(false)
    expect(cancelsInProgress('concurrency: ci\n')).toBe(false)
    expect(cancelsInProgress('concurrency:\n  group: x\n')).toBe(false)
  })
  it('gives up on expressions and per-job concurrency', () => {
    expect(cancelsInProgress("concurrency:\n  group: x\n  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}\n")).toBeUndefined()
    expect(cancelsInProgress('jobs:\n  a:\n    concurrency:\n      group: x\n      cancel-in-progress: true\n')).toBeUndefined()
  })
})
