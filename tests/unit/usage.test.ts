import { describe, expect, it } from 'vitest'
import {
  burnRate, dayRate, emptyUsage, estimatePoints, finishRun, FIVE_HOURS_S, formatDuration, formatPoints, MAX_PAIR_GAP_MS,
  paceLevel, pointsPerDollar, readingFromEvent, recordReading, windowExpired, type UsageWindow,
} from '../../src/model/usage'

const RESET = 1_800_000_000 // epoch seconds
const w = (u: number, at: number, resetsAt = RESET): UsageWindow => ({ utilization: u, resetsAt, at })
const MIN = 60_000

describe('readingFromEvent', () => {
  const event = { fiveHour: { utilization: 0.62, resetsAt: RESET }, sevenDay: { utilization: 0.32, resetsAt: RESET + 99 } }
  it('reads both windows from a real-shaped event', () => {
    expect(readingFromEvent(event, 5)).toEqual({ fiveHour: { utilization: 0.62, resetsAt: RESET, at: 5 }, sevenDay: { utilization: 0.32, resetsAt: RESET + 99, at: 5 } })
  })
  it('copes with only one window', () => {
    const e = { fiveHour: { utilization: 0.1, resetsAt: RESET } }
    expect(readingFromEvent(e, 1)).toEqual({ fiveHour: { utilization: 0.1, resetsAt: RESET, at: 1 }, sevenDay: undefined })
  })
  it.each([[{}], [{ fiveHour: { utilization: 'x', resetsAt: 1 } }], [null], [undefined]])('ignores an event with no usable reading: %j', (e) => {
    expect(readingFromEvent(e, 1)).toBeUndefined()
  })
  it('records the newest readings in the state', () => {
    const s = emptyUsage(); recordReading(s, readingFromEvent(event, 7)!)
    expect(s.fiveHour?.utilization).toBe(0.62); expect(s.sevenDay?.utilization).toBe(0.32)
    recordReading(s, { fiveHour: w(0.7, 9) })
    expect(s.fiveHour?.utilization).toBe(0.7); expect(s.sevenDay?.utilization).toBe(0.32) // untouched
  })
})

describe('learning how many points a dollar is worth', () => {
  const run = (costUsd: number, end: UsageWindow | undefined, overlapped = false) => ({ costUsd, lastReading: end, overlapped })

  it('measures the meter’s movement between consecutive runs against their cost', () => {
    const s = emptyUsage()
    finishRun(s, run(0.5, w(0.10, 0)))               // first run: only sets the baseline
    expect(s.calibration).toEqual({ costUsd: 0, points: 0 })
    finishRun(s, run(0.5, w(0.12, 5 * MIN)))          // 2 points for $0.50
    finishRun(s, run(0.5, w(0.15, 9 * MIN)))          // 3 points for $0.50
    expect(s.calibration.costUsd).toBeCloseTo(1.0); expect(s.calibration.points).toBeCloseTo(5)
    expect(pointsPerDollar(s)).toBeCloseTo(5)         // 5 points per dollar
    expect(estimatePoints(0.2, s)).toBeCloseTo(1)
  })

  it('shows nothing until enough movement has been seen', () => {
    const s = emptyUsage()
    finishRun(s, run(0.4, w(0.10, 0))); finishRun(s, run(0.4, w(0.12, MIN)))
    expect(pointsPerDollar(s)).toBeUndefined() // only 2 points observed
    expect(estimatePoints(1, s)).toBeUndefined()
  })

  it('needs a minimum spend as well as minimum points', () => {
    const s = emptyUsage(); s.calibration = { costUsd: 0.1, points: 9 }
    expect(pointsPerDollar(s)).toBeUndefined()
  })

  it('does not learn from runs that overlapped another run', () => {
    const s = emptyUsage()
    finishRun(s, run(1, w(0.1, 0)))
    finishRun(s, run(1, w(0.5, MIN), true))
    expect(s.calibration).toEqual({ costUsd: 0, points: 0 })
    expect(s.lastRunEnd?.utilization).toBe(0.5) // but it is still the baseline for the next one
  })

  it('does not learn across a window reset (the meter would fall) or a long gap', () => {
    const s = emptyUsage()
    finishRun(s, run(1, w(0.9, 0)))
    finishRun(s, run(1, w(0.02, MIN, RESET + FIVE_HOURS_S)))        // new window
    finishRun(s, run(1, w(0.05, MIN + MAX_PAIR_GAP_MS + 1)))        // too long since the last run
    finishRun(s, run(1, w(0.04, MIN + MAX_PAIR_GAP_MS + 2 * MIN)))  // meter went down: ignore
    expect(s.calibration).toEqual({ costUsd: 0, points: 0 })
  })

  it('ignores free runs and runs with no reading', () => {
    const s = emptyUsage()
    finishRun(s, run(0, w(0.1, 0))); finishRun(s, run(0, w(0.2, MIN))); finishRun(s, run(1, undefined))
    expect(s.calibration).toEqual({ costUsd: 0, points: 0 })
  })

  it('averages out the 1-point resolution over many small runs', () => {
    // A true rate of 4 points per dollar, read through a meter that only shows whole points.
    const s = emptyUsage(); let spent = 0
    finishRun(s, run(0.1, w(0, 0)))
    for (let i = 1; i <= 60; i++) { spent += 0.1; finishRun(s, run(0.1, w(Math.floor(spent * 4) / 100, i * MIN))) }
    expect(pointsPerDollar(s)!).toBeGreaterThan(3.7); expect(pointsPerDollar(s)!).toBeLessThan(4.3)
  })
})

describe('burn rate', () => {
  const start = RESET - FIVE_HOURS_S
  it('is the points used per hour since the window began', () => {
    expect(burnRate(w(0.5, (start + 2.5 * 3600) * 1000))).toBeCloseTo(20) // 50% after 2.5h = an even pace
    expect(burnRate(w(0.62, (start + 2.2 * 3600) * 1000))).toBeCloseTo(28.18, 1)
  })
  it('is measured over the last hour when there are readings from it', () => {
    const now = (start + 3 * 3600) * 1000
    const hist = [w(0.2, now - 2 * 3600_000), w(0.3, now - 1800_000), w(0.4, now)]
    expect(burnRate(hist[2], hist)).toBeCloseTo(20) // 10 points in half an hour; the 2h-old reading is ignored
    expect(burnRate(hist[2], [hist[2]])).toBeCloseTo(13.33, 1) // no history: since the window began
  })
  it('is withheld early in a window, or with nothing used', () => {
    expect(burnRate(w(0.05, (start + 600) * 1000))).toBeUndefined() // 10 minutes in
    expect(burnRate(w(0, (start + 3 * 3600) * 1000))).toBeUndefined()
    expect(burnRate(undefined)).toBeUndefined()
  })
})

describe('formatting', () => {
  it.each([[0, '0%'], [0.04, '<0.1%'], [0.4, '~0.4%'], [2.44, '~2.4%'], [9.96, '~10.0%'], [12.4, '~12%'], [101, '~101%']])('formats %s points as %s', (p, s) => {
    expect(formatPoints(p)).toBe(s)
  })
  it.each([[30_000, '<1m'], [12 * MIN, '12m'], [60 * MIN, '1h 00m'], [167 * MIN, '2h 47m']])('formats %s ms as %s', (ms, s) => {
    expect(formatDuration(ms)).toBe(s)
  })
  it('knows when a window has passed', () => {
    expect(windowExpired(w(0.5, 0), RESET * 1000 - 1)).toBe(false)
    expect(windowExpired(w(0.5, 0), RESET * 1000)).toBe(true)
    expect(windowExpired(undefined, 0)).toBe(false)
  })
})

describe('weekly pace and history', () => {
  const WEEK_RESET = RESET + 3 * 86400
  const start = WEEK_RESET - 7 * 86400
  const ww = (u: number, at: number): UsageWindow => ({ utilization: u, resetsAt: WEEK_RESET, at })
  it('is points per day over the last day when there are readings from it', () => {
    const now = (start + 4 * 86400) * 1000
    const hist = [ww(0.2, now - 3 * 86400_000), ww(0.3, now - 12 * 3600_000), ww(0.36, now)]
    expect(dayRate(hist[2], hist)).toBeCloseTo(12) // 6 points in half a day
    expect(dayRate(hist[2], [hist[2]])).toBeCloseTo(9) // no history: 36% over 4 days
  })
  it('thins the stored history to one reading per few minutes and drops old ones', () => {
    const s = emptyUsage(); const t0 = start * 1000
    for (let i = 0; i < 10; i++) recordReading(s, { sevenDay: ww(0.1 + i / 100, t0 + i * 60_000) })
    expect(s.weekHistory!.length).toBe(1) // a burst of readings collapses to the latest
    recordReading(s, { sevenDay: ww(0.3, t0 + 20 * 60_000) })
    expect(s.weekHistory!.length).toBe(2)
    recordReading(s, { sevenDay: ww(0.5, t0 + 2 * 86400_000) })
    expect(s.weekHistory!.length).toBe(1)
  })
})

describe('paceLevel', () => {
  it('flags nothing at or below an even pace of 20%/h, or with no rate', () => {
    expect(paceLevel(undefined)).toBeUndefined()
    expect(paceLevel(0)).toBeUndefined()
    expect(paceLevel(20)).toBeUndefined()
  })
  it('is "fast" above 20%/h up to and including 25%/h', () => {
    expect(paceLevel(20.1)).toBe('fast')
    expect(paceLevel(25)).toBe('fast')
  })
  it('is "very-fast" (red) above 25%/h', () => {
    expect(paceLevel(25.1)).toBe('very-fast')
    expect(paceLevel(100)).toBe('very-fast')
  })
})

describe('one-model weekly limits', () => {
  const fable = { model: 'Fable', utilization: 0.78, resetsAt: 4_000_000_000 }
  it('are kept until a reading lists them again, and cleared by an empty list', () => {
    const s: Parameters<typeof recordReading>[0] = { calibration: { costUsd: 0, points: 0 } }
    recordReading(s, readingFromEvent({ modelWeeks: [fable] }, 5)!)
    expect(s.modelWeeks).toEqual([{ ...fable, at: 5 }])
    recordReading(s, readingFromEvent({ fiveHour: { utilization: 0.1, resetsAt: 9 } }, 6)!) // a run's event says nothing about them
    expect(s.modelWeeks).toHaveLength(1)
    recordReading(s, readingFromEvent({ modelWeeks: [] }, 7)!)
    expect(s.modelWeeks).toBeUndefined()
  })
})
