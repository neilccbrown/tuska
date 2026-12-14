import { describe, expect, it } from 'vitest'
import { allowanceFromAppServer } from '../../electron/backends/codex'
import { allowanceFromQuota } from '../../electron/backends/copilot'
import { quotaFromUsageOutput } from '../../electron/backends/claude'

const report = { type: 'assistant', usage_report: { rate_limits: { limits: [
  { kind: 'session', percent: 46, resets_at: '2026-12-06T22:30:00.446333+00:00' },
  { kind: 'weekly_all', percent: 6, resets_at: '2026-12-13T17:00:00+00:00' },
] } } }

describe('Claude /usage output', () => {
  it('reads the 5-hour and 7-day windows from the usage report', () => {
    const out = quotaFromUsageOutput(`{"type":"system"}\n${JSON.stringify(report)}\n{"type":"result"}`)
    expect(out).toEqual([{ type: 'quota',
      fiveHour: { utilization: 0.46, resetsAt: Date.parse('2026-12-06T22:30:00.446333+00:00') / 1000 },
      sevenDay: { utilization: 0.06, resetsAt: Date.parse('2026-12-13T17:00:00+00:00') / 1000 },
      modelWeeks: [] }])
  })
  it('reads one-model weekly limits, skipping any without a model name or a usable figure', () => {
    const at = '2026-12-09T03:59:59+00:00'
    const scoped = (display_name: unknown, percent: unknown) => ({ kind: 'weekly_scoped', percent, resets_at: at, scope: { model: { display_name }, surface: null } })
    const limits = [...report.usage_report.rate_limits.limits, scoped('Fable', 78), scoped(undefined, 5), scoped('Opus', null), { kind: 'weekly_scoped', percent: 1, resets_at: at, scope: null }]
    const [ev] = quotaFromUsageOutput(JSON.stringify({ usage_report: { rate_limits: { limits } } }))
    expect(ev).toMatchObject({ modelWeeks: [{ model: 'Fable', utilization: 0.78, resetsAt: Date.parse(at) / 1000 }] })
    expect((ev as { modelWeeks: unknown[] }).modelWeeks).toHaveLength(1)
  })
  it('reads usage credits, given in cents, and says when they are off', () => {
    const read = (extra_usage: unknown) => quotaFromUsageOutput(JSON.stringify({ usage_report: { rate_limits: { ...report.usage_report.rate_limits, extra_usage } } }))[0]
    expect(read({ is_enabled: true, monthly_limit: 4000, used_credits: 1011, utilization: 25.275, currency: 'USD' })).toMatchObject({ extraUsage: { used: 10.11, limit: 40, currency: 'USD' } })
    expect(read({ is_enabled: true, monthly_limit: null, used_credits: 500, currency: 'JPY' })).toMatchObject({ extraUsage: { used: 500, limit: undefined, currency: 'JPY' } })
    expect(read({ is_enabled: false })).toMatchObject({ extraUsage: null })
    expect(read(undefined)).not.toHaveProperty('extraUsage')
  })
  it('gives nothing for output without a report (signed out, API key, errors)', () => {
    expect(quotaFromUsageOutput('')).toEqual([])
    expect(quotaFromUsageOutput('not json\n{"type":"result"}')).toEqual([])
    expect(quotaFromUsageOutput(JSON.stringify({ usage_report: { rate_limits: { limits: [] } } }))).toEqual([])
  })
})

describe('Codex app-server limits', () => {
  it('maps the camelCase reading onto an allowance', () => {
    const ev = allowanceFromAppServer({ rateLimits: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 99 }, secondary: null, credits: { hasCredits: false, unlimited: false, balance: null }, planType: 'free' } })
    expect(ev).toEqual({ type: 'allowance', harness: 'codex', plan: 'free', credits: undefined, windows: [{ utilization: 0.25, minutes: 300, resetsAt: 99 }] })
  })
  it('gives nothing for an unfamiliar reply', () => {
    expect(allowanceFromAppServer({})).toBeUndefined()
    expect(allowanceFromAppServer(undefined)).toBeUndefined()
  })
})

describe('Copilot quotas without an entitlement', () => {
  it('leaves out a quota the plan does not have', () => {
    expect(allowanceFromQuota({ premium_interactions: { hasQuota: false, remainingPercentage: 0 }, chat: { hasQuota: true, remainingPercentage: 75, resetDate: '2027-01-01T00:00:00.000Z' } }))
      .toEqual([{ type: 'allowance', harness: 'copilot', windows: [{ label: 'Chat', minutes: 44640, utilization: 0.25, resetsAt: Date.parse('2027-01-01T00:00:00.000Z') / 1000 }] }])
  })
})
