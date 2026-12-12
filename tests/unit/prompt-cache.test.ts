import { afterEach, describe, expect, it, vi } from 'vitest'
import { translateClaudeEvent } from '../../electron/backends/claude'
import { applyAgentEvent } from '../../src/model/events'
import { cacheSuspicion } from '../../src/model/cacheHealth'
import { cacheAnomaly, cacheWarning } from '../../src/model/promptCache'
import type { CacheAnomaly } from '../../src/platform/types'
import type { Task } from '../../src/model/types'

const MIN = 60_000
const cached = (messageId: string, lifetimeMs?: number | null) => ({ type: 'cache' as const, messageId, lifetimeMs, read: 90, written: 10 })
const reply = (usage: unknown, extra: object = {}) =>
  translateClaudeEvent({ type: 'assistant', message: { id: 'm1', content: [], usage }, ...extra })
const written = (fiveMin: number, hour: number) => ({ cache_creation_input_tokens: fiveMin + hour, cache_creation: { ephemeral_5m_input_tokens: fiveMin, ephemeral_1h_input_tokens: hour } })

describe('cache use in Claude replies', () => {
  it('takes the lifetime from what was written, preferring the hour', () => {
    expect(reply(written(0, 9))).toMatchObject([{ type: 'cache', messageId: 'm1', lifetimeMs: 60 * MIN }])
    expect(reply(written(9, 0))).toMatchObject([{ type: 'cache', messageId: 'm1', lifetimeMs: 5 * MIN }])
    expect(reply(written(9, 9))).toMatchObject([{ type: 'cache', messageId: 'm1', lifetimeMs: 60 * MIN }])
  })
  it('reports a read with no lifetime', () => {
    expect(reply({ cache_read_input_tokens: 50 })).toMatchObject([{ type: 'cache', messageId: 'm1', lifetimeMs: undefined, read: 50, written: 0 }])
  })
  it('says nothing for a sub-agent, an untouched cache or missing fields', () => {
    expect(reply(written(0, 9), { parent_tool_use_id: 'p' })).toEqual([])
    expect(reply({ input_tokens: 3, cache_read_input_tokens: 0, ...written(0, 0) })).toEqual([])
    expect(reply(undefined)).toEqual([])
    expect(translateClaudeEvent({ type: 'assistant', message: { content: [], usage: written(0, 9) } })).toEqual([])
  })
})

describe('lifetimes read from the names of the counts', () => {
  const made = (cache_creation: object) => reply({ cache_creation_input_tokens: 9, cache_creation })[0]
  it('follows a length of time not seen before', () => {
    expect(made({ ephemeral_30m_input_tokens: 9 })).toMatchObject({ lifetimeMs: 30 * MIN })
    expect(made({ ephemeral_2h_input_tokens: 9 })).toMatchObject({ lifetimeMs: 120 * MIN })
  })
  it('gives none, and names what it saw, for a form it does not know', () => {
    expect(made({ ephemeral_1d_input_tokens: 9 })).toMatchObject({ lifetimeMs: null, unknownFields: ['ephemeral_1d_input_tokens'] })
    expect(made({ ephemeral_1h_input_tokens: 5, forever_input_tokens: 4 })).toMatchObject({ lifetimeMs: null })
    expect(reply({ cache_creation_input_tokens: 9 })[0]).toMatchObject({ lifetimeMs: null, unknownFields: [] })
  })
  it('reports a compaction', () => {
    expect(translateClaudeEvent({ type: 'system', subtype: 'compact_boundary' })).toEqual([{ type: 'compacted' }])
  })
})

describe('the time the cache was last used', () => {
  afterEach(() => vi.useRealTimers())
  const task = () => ({ messages: [], status: 'running' }) as unknown as Task

  it('is set by the first piece of each reply, and a read keeps the known lifetime', () => {
    vi.useFakeTimers({ now: 1000 })
    const t = task()
    applyAgentEvent(t, cached('a', 60 * MIN))
    vi.setSystemTime(2000)
    applyAgentEvent(t, cached('a', 60 * MIN))
    expect(t.promptCache).toEqual({ at: 1000, lifetimeMs: 60 * MIN, messageId: 'a', size: 100 })
    applyAgentEvent(t, cached('b'))
    expect(t.promptCache).toEqual({ at: 2000, lifetimeMs: 60 * MIN, messageId: 'b', size: 100 })
  })
  it('is forgotten when something is cached for an unknown length of time', () => {
    const t = task()
    applyAgentEvent(t, cached('a', 60 * MIN))
    applyAgentEvent(t, cached('b', null))
    expect(t.promptCache).toBeUndefined()
  })
  it('is left unset when no lifetime has ever been reported', () => {
    const t = task()
    applyAgentEvent(t, cached('a'))
    expect(t.promptCache).toBeUndefined()
  })
})

describe('cacheWarning', () => {
  const hour = { at: 0, lifetimeMs: 60 * MIN, messageId: 'a' }
  it('is absent until half the lifetime has gone', () => {
    for (const at of [-5000, 0, 29 * MIN, 30 * MIN]) expect(cacheWarning(hour, at)).toBeUndefined()
    expect(cacheWarning(undefined, 0)).toBeUndefined()
  })
  it('stays full, marked expired, from the end of the lifetime on', () => {
    for (const at of [60 * MIN, 600 * MIN]) expect(cacheWarning(hour, at)).toEqual({ fraction: 1, minutes: 0, expired: true })
  })
  it('rises from nothing at 50% to full at 95%, and stays full until expiry', () => {
    expect(cacheWarning(hour, 0.725 * 60 * MIN)?.fraction).toBeCloseTo(0.5)
    expect(cacheWarning(hour, 0.95 * 60 * MIN)).toEqual({ fraction: 1, minutes: 0, expired: false })
    expect(cacheWarning(hour, 59 * MIN)).toEqual({ fraction: 1, minutes: 0, expired: false })
    expect(cacheWarning(hour, 40 * MIN)?.minutes).toBe(17)
  })
  it('scales to a five-minute lifetime', () => {
    const five = { at: 0, lifetimeMs: 5 * MIN, messageId: 'a' }
    expect(cacheWarning(five, 2 * MIN)).toBeUndefined()
    expect(cacheWarning(five, 4.75 * MIN)?.fraction).toBe(1)
  })
})

describe('cacheAnomaly', () => {
  const before = { at: 0, lifetimeMs: 60 * MIN, messageId: 'a', size: 1000, model: 'm', effort: 'high' }
  const task = { promptCache: before, runEffort: 'high', sessionId: 's' }
  const ev = { ...cached('b'), model: 'm', read: 100, written: 900 }

  it('notes a miss while the cache should have been warm', () => {
    expect(cacheAnomaly(task, ev, 10 * MIN)).toEqual({ kind: 'early-miss', at: '1970-01-01T00:10:00.000Z', sessionId: 's', model: 'm', readTokens: 100, writtenTokens: 900, expectedTokens: 1000, minutesSinceUse: 10, lifetimeMinutes: 60 })
  })
  it('says nothing when the miss is expected or explained, or there was none', () => {
    expect(cacheAnomaly(task, ev, 58 * MIN)).toBeUndefined()
    expect(cacheAnomaly(task, { ...ev, read: 500 }, MIN)).toBeUndefined()
    expect(cacheAnomaly(task, { ...ev, model: 'other' }, MIN)).toBeUndefined()
    expect(cacheAnomaly({ ...task, runEffort: 'low' }, ev, MIN)).toBeUndefined()
    expect(cacheAnomaly({ ...task, promptCache: { ...before, size: undefined } }, ev, MIN)).toBeUndefined() // compacted
    expect(cacheAnomaly({ ...task, promptCache: undefined }, ev, MIN)).toBeUndefined()
    expect(cacheAnomaly(task, { ...ev, messageId: 'a' }, MIN)).toBeUndefined()
  })
  it('notes an unknown form of lifetime even for a first reply', () => {
    expect(cacheAnomaly({ sessionId: 's' }, { ...ev, unknownFields: ['x'] }, 0)).toMatchObject({ kind: 'unknown-lifetime', fields: ['x'] })
  })
})

describe('cacheSuspicion', () => {
  const NOW = Date.parse('2026-01-10T00:00:00Z')
  const DAY = 24 * 60 * MIN
  const note = (kind: CacheAnomaly['kind'], age: number, fields?: string[]) =>
    ({ kind, at: new Date(NOW - age).toISOString(), sessionId: 's', readTokens: 0, writtenTokens: 1, fields })
  const misses = (n: number, age = MIN) => Array.from({ length: n }, () => note('early-miss', age))

  it('takes three recent misses, or one unknown lifetime', () => {
    expect(cacheSuspicion([], NOW)).toBeUndefined()
    expect(cacheSuspicion(misses(2), NOW)).toBeUndefined()
    expect(cacheSuspicion(misses(3), NOW)).toContain('3 replies')
    expect(cacheSuspicion([note('unknown-lifetime', MIN, ['a']), note('unknown-lifetime', MIN, ['a'])], NOW)).toContain('(a)')
  })
  it('ignores old notes, and those from before it was dismissed', () => {
    expect(cacheSuspicion([...misses(2), ...misses(1, 8 * DAY)], NOW)).toBeUndefined()
    expect(cacheSuspicion(misses(3), NOW, NOW)).toBeUndefined()
    expect(cacheSuspicion([...misses(3, 2 * DAY), ...misses(1)], NOW, NOW - DAY)).toBeUndefined()
  })
})
