import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script without type declarations
import { ciProblem, datePrefix, latestOpenRc, nextRcTag, nextReleaseTag, releaseTagFor } from '../../scripts/release.mjs'

const dec4 = new Date(Date.UTC(2026, 11, 4, 12))

describe('release versions', () => {
  it('formats the date without zero padding', () => {
    expect(datePrefix(dec4)).toBe('2026.1204')
    expect(datePrefix(new Date(Date.UTC(2027, 0, 5)))).toBe('2027.105')
  })

  it('starts a day at release 1, candidate 1', () => {
    expect(nextRcTag([], dec4)).toBe('v2026.1204.1-rc.1')
    expect(nextRcTag(['v2026.1203.1', 'v2026.1203.1-rc.1'], dec4)).toBe('v2026.1204.1-rc.1')
  })

  it('continues the open release with another candidate', () => {
    expect(nextRcTag(['v2026.1204.1-rc.1'], dec4)).toBe('v2026.1204.1-rc.2')
    expect(nextRcTag(['v2026.1204.1-rc.1', 'v2026.1204.1-rc.2'], dec4)).toBe('v2026.1204.1-rc.3')
  })

  it('moves to the next release of the day once one has shipped', () => {
    expect(nextRcTag(['v2026.1204.1-rc.1', 'v2026.1204.1'], dec4)).toBe('v2026.1204.2-rc.1')
  })

  it('numbers a release made without a candidate', () => {
    expect(nextReleaseTag([], dec4)).toBe('v2026.1204.1')
    expect(nextReleaseTag(['v2026.1203.2'], dec4)).toBe('v2026.1204.1')
    expect(nextReleaseTag(['v2026.1204.1'], dec4)).toBe('v2026.1204.2')
    expect(nextReleaseTag(['v2026.1204.1', 'v2026.1204.2-rc.3'], dec4)).toBe('v2026.1204.2')
  })

  it('derives the release tag from a candidate', () => {
    expect(releaseTagFor('v2026.1204.1-rc.2')).toBe('v2026.1204.1')
    expect(() => releaseTagFor('v2026.1204.1')).toThrow()
  })

  it('finds the newest unreleased candidate', () => {
    expect(latestOpenRc([])).toBeUndefined()
    expect(latestOpenRc(['v2026.1204.1-rc.1', 'v2026.1204.1-rc.2', 'v2026.1203.1-rc.1'])).toBe('v2026.1204.1-rc.2')
    expect(latestOpenRc(['v2026.1204.1-rc.1', 'v2026.1204.1'])).toBeUndefined()
    expect(latestOpenRc(['v2026.1204.1-rc.10', 'v2026.1204.1-rc.9'])).toBe('v2026.1204.1-rc.10')
  })

  it('drops a candidate once a later version has been released', () => {
    expect(latestOpenRc(['v2026.1203.1-rc.7', 'v2026.1204.1'])).toBeUndefined()
    expect(latestOpenRc(['v2026.1204.1-rc.1', 'v2026.1204.2'])).toBeUndefined()
    expect(latestOpenRc(['v2026.1204.1', 'v2026.1204.2-rc.1', 'not-a-version'])).toBe('v2026.1204.2-rc.1')
  })
})

describe('a tag needs CI to have passed', () => {
  const run = (status: string, conclusion: string) => ({ status, conclusion, url: 'https://ci/1' })

  it('allows a commit whose latest run succeeded, whatever happened before', () => {
    expect(ciProblem([run('completed', 'success')])).toBeUndefined()
    expect(ciProblem([run('completed', 'success'), run('completed', 'failure')])).toBeUndefined()
  })

  it('refuses a commit with no run, or one still going', () => {
    expect(ciProblem([])).toMatch(/has not run/)
    expect(ciProblem([run('in_progress', '')])).toMatch(/not finished/)
    expect(ciProblem([run('queued', '')])).toMatch(/not finished/)
  })

  it.each(['failure', 'cancelled', 'timed_out', 'skipped'])('refuses a run that ended in %s', (conclusion) => {
    expect(ciProblem([run('completed', conclusion), run('completed', 'success')])).toContain(conclusion)
  })
})
