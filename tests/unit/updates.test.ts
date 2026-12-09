import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkForUpdate, isNewer } from '../../electron/updates'

describe('isNewer', () => {
  it('compares dates and counters', () => {
    expect(isNewer('v2026.1205.1', '2026.1204.3')).toBe(true)
    expect(isNewer('v2026.1204.2', '2026.1204.2')).toBe(false)
    expect(isNewer('v2026.1204.1', '2026.1204.2')).toBe(false)
    expect(isNewer('v2026.1204.1', '2026.1204.1-rc.2')).toBe(true)
    expect(isNewer('garbage', '2026.1204.1')).toBe(false)
  })
})

describe('checkForUpdate', () => {
  it('asks GitHub at most once a day', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'c.json')
    let calls = 0
    const fetchTag = async () => { calls++; return 'v2026.1205.1' }
    const t0 = 1_000_000_000_000
    expect((await checkForUpdate(file, '2026.1204.1', t0, fetchTag))?.url).toBe('https://github.com/neilccbrown/tuska/releases/tag/v2026.1205.1')
    expect((await checkForUpdate(file, '2026.1204.1', t0 + 3600_000, fetchTag))?.version).toBe('2026.1205.1')
    expect(calls).toBe(1)
    await checkForUpdate(file, '2026.1205.1', t0 + 25 * 3600_000, fetchTag)
    expect(calls).toBe(2)
  })
  it('skips the cache when forced, and falls back to it if the request fails', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'c.json')
    const t0 = 1_000_000_000_000
    await checkForUpdate(file, '2026.1204.1', t0, async () => 'v2026.1205.1')
    expect((await checkForUpdate(file, '2026.1204.1', t0 + 60_000, async () => 'v2026.1205.2', true))?.version).toBe('2026.1205.2')
    expect((await checkForUpdate(file, '2026.1204.1', t0 + 120_000, async () => { throw new Error('offline') }, true))?.version).toBe('2026.1205.2')
  })
  it('returns null when the check fails', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'c.json')
    expect(await checkForUpdate(file, '2026.1204.1', 1, async () => { throw new Error('offline') })).toBeNull()
  })
})
