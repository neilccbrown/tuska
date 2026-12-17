import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript build script
import { judge, testLegs } from '../../scripts/ci-gate.mjs'

const job = (name: string, conclusion: string | null) => ({ name, conclusion })
const good = [
  job('Package (ubuntu-latest)', 'success'),
  job('Package (windows-latest)', 'success'),
  job('Package (macos-latest)', 'success'),
  job('Test packaged (ubuntu-latest)', 'success'),
  job('Test packaged (macos-latest)', 'success'),
  job('Test from source (macos-latest)', 'success'),
]
const without = (name: string, conclusion: string | null) => good.map((j) => (j.name === name ? job(name, conclusion) : j))

describe('judging the Electron run', () => {
  it('accepts a run where everything passed, Mac included', () => {
    expect(judge(good, { candidate: false })).toEqual({ ok: true, macBuilt: true, problems: [] })
  })

  it('ignores jobs that are not packaging or testing', () => {
    const r = judge([...good, job('CI / Unit tests', 'failure'), job('Publish GitHub release', null)], { candidate: true })
    expect(r.ok).toBe(true)
  })

  it('lets a candidate go out when the Mac package was cancelled (no runner), without the Mac build', () => {
    for (const mac of ['cancelled', 'skipped']) {
      const r = judge(without('Package (macos-latest)', mac), { candidate: true })
      expect(r).toMatchObject({ ok: true, macBuilt: false, problems: [] })
    }
  })

  it('lets a candidate go out when only a Mac test never ran, but without the (untested) Mac build', () => {
    const r = judge(without('Test packaged (macos-latest)', 'cancelled'), { candidate: true })
    expect(r).toMatchObject({ ok: true, macBuilt: false })
  })

  it('blocks a candidate when the Mac build ran and failed', () => {
    for (const name of ['Package (macos-latest)', 'Test packaged (macos-latest)', 'Test from source (macos-latest)']) {
      for (const c of ['failure', 'timed_out']) {
        const r = judge(without(name, c), { candidate: true })
        expect(r.ok).toBe(false)
        expect(r.problems).toEqual([`${name}: ${c}`])
      }
    }
  })

  it('blocks a full release when the Mac build never ran', () => {
    const r = judge(without('Package (macos-latest)', 'cancelled'), { candidate: false })
    expect(r.ok).toBe(false)
    expect(r.problems[0]).toMatch(/needs its Mac build/)
  })

  it('blocks whatever the tag when a Linux or Windows job did not succeed', () => {
    for (const candidate of [true, false]) {
      for (const c of ['failure', 'cancelled', 'skipped', null]) {
        for (const name of ['Package (ubuntu-latest)', 'Test packaged (ubuntu-latest)', 'Package (windows-latest)']) {
          expect(judge(without(name, c), { candidate }).ok).toBe(false)
        }
      }
    }
  })

  it('blocks when the tests were skipped altogether (their matrix never expanded)', () => {
    const jobs = [...good.filter((j) => !j.name.startsWith('Test')), job('Test ${{ matrix.test }} (${{ matrix.os }})', 'skipped')]
    expect(judge(jobs, { candidate: true }).ok).toBe(false)
  })

  it('can look at the packages alone, before any test has run', () => {
    const jobs = [job('Package (ubuntu-latest)', 'success'), job('Package (macos-latest)', 'cancelled'), job('Test packaged (ubuntu-latest)', null)]
    expect(judge(jobs, { candidate: true, only: /^Package / })).toMatchObject({ ok: true, macBuilt: false })
    expect(judge([job('Package (macos-latest)', 'failure')], { candidate: true, only: /^Package / }).ok).toBe(false)
  })

  it('does not count a Mac build when there are no Mac jobs at all', () => {
    expect(judge([job('Package (ubuntu-latest)', 'success')], { candidate: true })).toMatchObject({ ok: true, macBuilt: false })
  })

  it('leaves the Mac tests out when there is no Mac build, and keeps them when there is', () => {
    const legs = [{ test: 'packaged', os: 'ubuntu-latest' }, { test: 'packaged', os: 'macos-latest' }, { test: 'deb', os: 'ubuntu-latest' }]
    expect(testLegs(legs, true)).toEqual(legs)
    expect(testLegs(legs, false).map((l: { os: string }) => l.os)).toEqual(['ubuntu-latest', 'ubuntu-latest'])
  })

  it('has a test list that every leg of the workflow can use', () => {
    const legs = JSON.parse(fs.readFileSync('.github/electron-tests.json', 'utf8'))
    expect(legs.length).toBeGreaterThan(8)
    for (const leg of legs) expect(leg).toMatchObject({ test: expect.any(String), os: expect.any(String) })
    expect(legs.filter((l: { os: string }) => l.os === 'macos-latest')).toHaveLength(1)
  })
})
