import { describe, expect, it } from 'vitest'
import { DEFAULT_POLL as C, nextDelay } from '../../src/model/polling'

const now = 1_000_000
const idle = { ciQueued: 0, ciRunning: 0, authenticated: true }

describe('nextDelay', () => {
  it('checks rarely when CI is idle', () => {
    expect(nextDelay({ now, burstUntil: 0, stats: idle })).toBe(C.idleMs)
  })
  it('checks rarely before anything has been fetched', () => {
    expect(nextDelay({ now, burstUntil: 0 })).toBe(C.idleMs)
  })
  it.each([[{ ciQueued: 1, ciRunning: 0 }], [{ ciQueued: 0, ciRunning: 2 }], [{ ciQueued: 3, ciRunning: 1 }]])('checks often while a run is live: %j', (s) => {
    expect(nextDelay({ now, burstUntil: 0, stats: { ...s, authenticated: true } })).toBe(C.activeMs)
  })
  it('checks even more often just after a push, even when nothing is running yet', () => {
    expect(nextDelay({ now, burstUntil: now + 60_000, stats: idle })).toBe(C.burstMs)
  })
  it('uses the fastest applicable rate when a burst and a live run overlap', () => {
    expect(nextDelay({ now, burstUntil: now + 1, stats: { ciQueued: 1, ciRunning: 0, authenticated: true } })).toBe(Math.min(C.burstMs, C.activeMs))
  })
  it('falls back to the idle rate once the burst is over', () => {
    expect(nextDelay({ now, burstUntil: now, stats: idle })).toBe(C.idleMs) // burst ended exactly now
    expect(nextDelay({ now, burstUntil: now - 1, stats: idle })).toBe(C.idleMs)
  })
  it('never polls faster than the anonymous limit allows without a GitHub login', () => {
    const anon = { ciQueued: 1, ciRunning: 1, authenticated: false }
    expect(nextDelay({ now, burstUntil: now + 60_000, stats: anon })).toBe(C.anonymousMinMs)
    expect(nextDelay({ now, burstUntil: 0, stats: { ...anon, ciQueued: 0, ciRunning: 0 } })).toBe(Math.max(C.idleMs, C.anonymousMinMs)) // idle is already slower, if the floor is not higher
  })
  it('treats an unknown login state as authenticated (only an explicit false slows polling)', () => {
    expect(nextDelay({ now, burstUntil: 0, stats: { ciQueued: 1, ciRunning: 0 } })).toBe(C.activeMs)
  })
  it('keeps the rates in the intended order', () => {
    expect(C.burstMs).toBeLessThan(C.idleMs)
    expect(C.activeMs).toBeLessThan(C.idleMs)
    expect(C.anonymousMinMs).toBeGreaterThan(C.activeMs)
  })
})
