import { describe, expect, it } from 'vitest'
import { CALIBRATING_LABEL, costTooltip, taskPoints, taskUsageLabel, type TaskCost } from '../../src/model/cost'
import { emptyUsage, formatPoints, type UsageState } from '../../src/model/usage'

const cost = (over: Partial<TaskCost> = {}): TaskCost => ({ usd: 1, prompts: 1, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...over })
const calibrated = (): UsageState => ({ ...emptyUsage(), calibration: { costUsd: 2, points: 10 } }) // 5 points per dollar

describe('a task’s share of the 5-hour window', () => {
  it('is undefined until the conversion is calibrated, and for a task with no prompts', () => {
    expect(taskPoints(cost(), emptyUsage())).toBeUndefined()
    expect(taskPoints(cost({ prompts: 0 }), calibrated())).toBeUndefined()
  })

  it('is its dollars times the learned points per dollar', () => {
    expect(taskPoints(cost({ usd: 0.5 }), calibrated())).toBeCloseTo(2.5)
  })

  it('needs both enough observed points and enough spend to count as calibrated', () => {
    expect(taskPoints(cost(), { ...emptyUsage(), calibration: { costUsd: 10, points: 4.9 } })).toBeUndefined()
    expect(taskPoints(cost(), { ...emptyUsage(), calibration: { costUsd: 0.2, points: 50 } })).toBeUndefined()
  })
})

describe('taskUsageLabel', () => {
  it('shows a dimmed placeholder while calibrating', () => {
    expect(taskUsageLabel(cost(), emptyUsage())).toEqual({ text: CALIBRATING_LABEL, calibrating: true })
  })
  it('shows the estimate once calibrated', () => {
    expect(taskUsageLabel(cost({ usd: 1 }), calibrated())).toEqual({ text: formatPoints(5), calibrating: false })
    expect(taskUsageLabel(cost({ usd: 0.001 }), calibrated())).toEqual({ text: '<0.1%', calibrating: false })
  })
})

describe('costTooltip with usage', () => {
  it('explains the estimate once calibrated', () => {
    const t = costTooltip(cost({ usd: 2 }), calibrated())
    expect(t).toContain('Estimated at ~10% of a 5-hour window')
    expect(t).toContain('about 5.0 points per dollar')
    expect(t).toContain('learned from 10 points')
  })

  it('says what is still missing while calibrating, with singular and plural points', () => {
    expect(costTooltip(cost(), emptyUsage())).toContain('about 5 more points (and $0.25 more has been spent)')
    expect(costTooltip(cost(), { ...emptyUsage(), calibration: { costUsd: 0.1, points: 4 } })).toContain('about 1 more point (and $0.15 more')
  })

  it('lists tokens only when there are some, and pluralises prompts', () => {
    expect(costTooltip(cost({ usd: 0.5, prompts: 3 }))).toBe('$0.5000 over 3 prompts')
    expect(costTooltip(cost({ tokens: { input: 1200, output: 30, cacheRead: 5000, cacheWrite: 7 } }))).toBe('$1.0000 over 1 prompt\n6,237 tokens: 1,200 in, 30 out, 5,000 cache read, 7 cache write')
  })
})
