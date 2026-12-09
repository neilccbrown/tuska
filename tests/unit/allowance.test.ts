import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { allowanceFromRateLimits, lastRateLimits, readCodexAllowance } from '../../electron/backends/codex'
import { allowanceFromQuota } from '../../electron/backends/copilot'
import { translateClaudeEvent } from '../../electron/backends/claude'
import { emptyUsage, formatUsd, recordAllowance, windowLabel } from '../../src/model/usage'
import { tmpDir } from './helpers'

const limits = { primary: { used_percent: 25, window_minutes: 300, resets_at: 99 }, secondary: { used_percent: 60.5, window_minutes: 10080, resets_at: 999 }, credits: { has_credits: true, unlimited: false, balance: '12.5' }, plan_type: 'plus' }

describe('Codex limits', () => {
  it('turns recorded rate limits into windows, credits and plan', () => {
    expect(allowanceFromRateLimits(limits)).toEqual({
      type: 'allowance', harness: 'codex', plan: 'plus', credits: { balance: 12.5, unlimited: false },
      windows: [{ utilization: 0.25, minutes: 300, resetsAt: 99 }, { utilization: 0.605, minutes: 10080, resetsAt: 999 }],
    })
  })
  it('has nothing to say without windows or credits', () => {
    expect(allowanceFromRateLimits({ primary: null, secondary: null, credits: { has_credits: false, unlimited: false, balance: null } })).toBeUndefined()
    expect(allowanceFromRateLimits(undefined)).toBeUndefined()
  })
  it('takes the newest reading from a session file and survives junk', () => {
    const line = (p: number) => JSON.stringify({ payload: { type: 'token_count', rate_limits: { primary: { used_percent: p, window_minutes: 300, resets_at: 1 } } } })
    expect(lastRateLimits(`${line(1)}\n${line(2)}\n{"other":1}\n`)).toMatchObject({ primary: { used_percent: 2 } })
    expect(lastRateLimits('nothing here')).toBeUndefined()
    expect(lastRateLimits('"rate_limits" not json\n')).toBeUndefined()
  })
  it('finds the session file by thread id under CODEX_HOME', () => {
    const home = tmpDir()
    const dir = path.join(home, 'sessions', '2026', '12', '05')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'rollout-2026-12-05T07-59-30-abc-123.jsonl'), JSON.stringify({ payload: { rate_limits: limits } }) + '\n')
    expect(readCodexAllowance('abc-123', { CODEX_HOME: home })).toMatchObject({ harness: 'codex', plan: 'plus' })
    expect(readCodexAllowance('nope', { CODEX_HOME: home })).toBeUndefined()
    expect(readCodexAllowance('../../etc', { CODEX_HOME: home })).toBeUndefined()
  })
})

describe('Copilot quota', () => {
  it('reports metered quotas as used share, and skips unlimited ones', () => {
    const ev = allowanceFromQuota({
      premium_interactions: { remainingPercentage: 40, resetDate: '2027-01-01T00:00:00Z' },
      chat: { isUnlimitedEntitlement: true, remainingPercentage: 100 },
    })
    expect(ev).toEqual([{ type: 'allowance', harness: 'copilot', windows: [{ label: 'Premium', minutes: 44640, utilization: 0.6, resetsAt: 1798761600 }] }])
  })
  it.each([[undefined], [null], ['x'], [{}], [{ a: { remainingPercentage: 'x' } }]])('ignores unusable snapshots: %j', (s) => {
    expect(allowanceFromQuota(s)).toEqual([])
  })
})

describe('Claude overage', () => {
  it('flags extra usage being billed', () => {
    expect(translateClaudeEvent({ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: true } })).toEqual([{ type: 'allowance', harness: 'claude', windows: [], overage: true }])
    expect(translateClaudeEvent({ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: false } })).toEqual([{ type: 'allowance', harness: 'claude', windows: [], overage: false }])
  })
})

describe('recording allowances', () => {
  it('keeps the newest windows and merges partial readings', () => {
    const s = emptyUsage()
    recordAllowance(s, { harness: 'codex', windows: [{ utilization: 0.1, minutes: 300, resetsAt: 5 }], plan: 'plus' }, 1)
    recordAllowance(s, { harness: 'codex', windows: [{ utilization: 0.2, minutes: 300, resetsAt: 5 }, { utilization: NaN }] }, 2)
    expect(s.allowances?.codex).toMatchObject({ at: 2, plan: 'plus', windows: [{ utilization: 0.2, minutes: 300 }] })
    recordAllowance(s, { harness: 'claude', overage: true }, 3) // no windows: only the flag
    expect(s.allowances?.claude).toEqual({ at: 3, windows: [], overage: true })
  })
  it('formats window lengths and dollars', () => {
    expect([300, 10080, 43200, 90].map(windowLabel)).toEqual(['5h', '7d', '30d', '90m'])
    expect([0.07, 12.4, 130].map(formatUsd)).toEqual(['$0.07', '$12.40', '$130'])
  })
})
