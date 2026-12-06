import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { inferWorkflow, isPrCommit } from '../../electron/workflow'
import { suggestSetup, isValidTarget } from '../../src/model/workflow'
import { git, makeRepo } from './helpers'

describe('isPrCommit', () => {
  it('recognises GitHub and GitLab pull and merge requests, however they were merged', () => {
    expect(isPrCommit('Merge pull request #12 from a/b\n\nFix it')).toBe(true)
    expect(isPrCommit('Fix the thing (#345)')).toBe(true)
    expect(isPrCommit("Merge branch 'x' into 'main'\n\nSee merge request g/p!7")).toBe(true)
    expect(isPrCommit('Fix the thing (!9)')).toBe(true)
  })
  it('does not take ordinary commits, or mentions of issues in the middle, for pull requests', () => {
    expect(isPrCommit('Fix the thing')).toBe(false)
    expect(isPrCommit('Fix #12 properly')).toBe(false)
    expect(isPrCommit('Merge branch main into feature')).toBe(false)
  })
})

describe('inferWorkflow reads how a repository is worked on', () => {
  const made: string[] = []
  afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))
  const bare = (dir: string) => { const b = `${dir}-bare${made.length}`; made.push(dir, b); git(dir, `clone -q --bare . ${b}`); return b }
  const commit = (dir: string, msg: string) => { fs.writeFileSync(path.join(dir, `${Math.random()}.txt`), msg); git(dir, 'add -A'); git(dir, `commit -qm "${msg}"`) }

  it('counts commits that came in through pull requests, and finds CI configuration', async () => {
    const dir = makeRepo()
    for (let i = 1; i <= 6; i++) commit(dir, `Change ${i} (#${i})`)
    commit(dir, 'Direct commit')
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: ci\n')
    git(dir, 'add -A'); git(dir, 'commit -qm "Add CI"')
    const w = await inferWorkflow(bare(dir))
    expect(w).toMatchObject({ sampled: 9, viaPr: 6, ci: 'GitHub Actions' })
    expect(w.defaultBranch).toBeTruthy()
    expect(w.integrationBranch).toBeUndefined()
  })

  it('reports no CI and no pull requests for a plain repository', async () => {
    const dir = makeRepo()
    commit(dir, 'More')
    expect(await inferWorkflow(bare(dir))).toMatchObject({ sampled: 2, viaPr: 0, ci: undefined })
  })

  it('finds a develop branch that is ahead of the default branch, but not one that has diverged', async () => {
    const dir = makeRepo()
    git(dir, 'branch -M main'); git(dir, 'checkout -q -b develop'); commit(dir, 'on develop')
    git(dir, 'checkout -q main')
    expect((await inferWorkflow(bare(dir))).integrationBranch).toBe('develop')

    commit(dir, 'main moves on') // develop no longer contains main
    expect((await inferWorkflow(bare(dir))).integrationBranch).toBeUndefined()
  })
})

describe('suggestSetup', () => {
  const w = (over = {}) => ({ defaultBranch: 'main', sampled: 30, viaPr: 0, ...over })

  it('suggests pushing, waiting for CI, when history is direct commits and CI is set up', () => {
    const s = suggestSetup(w({ ci: 'GitHub Actions' }), false)
    expect(s).toMatchObject({ contribute: 'push', doneWhen: 'ci', target: '' })
    expect(s.reasons.join(' ')).toContain('none of the last 30 commits on main came from a pull request')
  })
  it('suggests pull requests when at least half the recent commits came from them', () => {
    expect(suggestSetup(w({ viaPr: 15, ci: 'x' }), false).contribute).toBe('pr')
    expect(suggestSetup(w({ viaPr: 14, ci: 'x' }), false).contribute).toBe('push')
  })
  it('treats a fork as a pull request workflow whatever the history says', () => {
    expect(suggestSetup(w(), true).contribute).toBe('pr')
  })
  it('is done at the pull request when there is no CI to wait for, and at CI when there is', () => {
    expect(suggestSetup(w({ viaPr: 30 }), false).doneWhen).toBe('pr')
    expect(suggestSetup(w({ viaPr: 30, ci: 'GitLab CI' }), false).doneWhen).toBe('ci')
    expect(suggestSetup(w(), false).doneWhen).toBe('ci') // pushing straight to main: nothing to wait for either way
  })
  it('says nothing from too little history, and suggests the defaults', () => {
    expect(suggestSetup(w({ sampled: 3, viaPr: 3 }), false)).toMatchObject({ contribute: 'push', doneWhen: 'ci' })
    expect(suggestSetup(undefined, false)).toEqual({ contribute: 'push', doneWhen: 'ci', target: '', reasons: [] })
  })
  it('targets an integration branch such as develop', () => {
    expect(suggestSetup(w({ integrationBranch: 'develop' }), false).target).toBe('origin/develop')
  })
})

describe('isValidTarget', () => {
  it('accepts blank and branch-like names, and rejects anything git could read as an option or a path trick', () => {
    for (const ok of ['', '  ', 'origin/main', 'upstream/release-1.2']) expect(isValidTarget(ok)).toBe(true)
    for (const bad of ['-x', 'a b', '/abs', 'a;b']) expect(isValidTarget(bad)).toBe(false)
  })
})
