import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_LIST, validateReport, type ClientReport } from '../../electron/telemetrySchema'
import { DEFAULT_TELEMETRY_URL, hostFields, sendTelemetry, telemetryUrl } from '../../electron/telemetry'
import {
  buildReport, currentCounters, DAY_MS, isDue, noteActiveMinute, noteArchived, noteContribute, noteEngage, noteFeature, noteRun, noteSession, noteTaskCreated, noteWebApp,
  repairCounters, resetTelemetry, sendNow, startTelemetry, telemetryEnabled,
} from '../../src/model/telemetry'

const client = (over: Partial<ClientReport> = {}): ClientReport => ({
  id: 'abcdef0123456789', start: '2026-12-01', end: '2026-12-06', lang: 'en', theme: 'light', projects: 2, sessions: 3, activeMinutes: 90, tasksCreated: 4, tasksWebApp: 1,
  archived: { done: 2, archive: 1 }, messagesPerTask: [3, 5, 1], taskMinutes: [12, 40, 7], contribute: 2, engage: { sessions: 1, messages: 4 }, runs: 3, features: { project_added: 1 }, ...over,
})
const full = (over: Record<string, unknown> = {}) => ({ v: 1, ...hostFields('1.2.3', 'darwin', 'arm64'), ...client(), ...over })

describe('validateReport', () => {
  it('accepts a complete report and returns only the known fields', () => {
    const r = validateReport({ ...full(), name: 'x', projectNames: ['secret'] })
    expect(r).toBeDefined()
    expect(Object.keys(r!).sort()).toEqual(['activeMinutes', 'app', 'arch', 'archived', 'contribute', 'end', 'engage', 'features', 'id', 'lang', 'messagesPerTask', 'os', 'projects', 'runs', 'sessions', 'start', 'taskMinutes', 'tasksCreated', 'tasksWebApp', 'theme', 'v'])
  })
  it.each([
    ['not an object', null], ['an array', []], ['a string', 'x'],
    ['the wrong version', full({ v: 2 })], ['a short id', full({ id: 'abc' })], ['an id with odd characters', full({ id: 'abcdef01 23456789!' })],
    ['a date with a time', full({ start: '2026-12-01T10:00:00Z' })], ['a long language', full({ lang: 'english' })], ['an odd theme', full({ theme: 'blue' })],
    ['a negative count', full({ sessions: -1 })], ['a fractional count', full({ sessions: 1.5 })], ['a huge count', full({ sessions: 1e12 })], ['a string count', full({ runs: '3' })],
    ['too many active minutes', full({ activeMinutes: 60 * 24 * 400 })],
    ['a list over the limit', full({ messagesPerTask: new Array(MAX_LIST + 1).fill(1) })], ['a list holding text', full({ taskMinutes: ['12'] })], ['a list that is not a list', full({ messagesPerTask: 5 })],
    ['an unknown feature', full({ features: { open_secret_file: 1 } })], ['features as an array', full({ features: [] })],
    ['an unknown os', full({ os: 'beos' })], ['a version with spaces', full({ app: '1 2' })],
  ])('rejects %s', (_name, bad) => { expect(validateReport(bad)).toBeUndefined() })
  it('accepts empty lists and no features', () => { expect(validateReport(full({ messagesPerTask: [], taskMinutes: [], features: {} }))).toBeDefined() })
  it('accepts a list exactly at the limit', () => { expect(validateReport(full({ messagesPerTask: new Array(MAX_LIST).fill(2) }))).toBeDefined() })
  it('rejects a report with free text smuggled into a number field', () => { expect(validateReport(full({ projects: 'my-secret-project' }))).toBeUndefined() })
})

describe('sendTelemetry (host)', () => {
  const ok = () => vi.fn(async () => new Response(null, { status: 204 }))
  it('posts the validated report with the app version, OS family and arch, and nothing else', async () => {
    const f = ok()
    expect(await sendTelemetry({ ...client(), secret: 'x' }, '1.2.3', { url: 'https://stats.example.com/e', fetchImpl: f as any })).toBe(true)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://stats.example.com/e')
    const body = JSON.parse(String(init.body))
    expect(body.app).toBe('1.2.3')
    expect(['mac', 'windows', 'linux', 'other']).toContain(body.os)
    expect(body.secret).toBeUndefined()
    expect(init.credentials).toBe('omit')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
  })
  it('sends nothing when no endpoint is configured', async () => {
    const f = ok()
    expect(await sendTelemetry(client(), '1.2.3', { url: '', fetchImpl: f as any })).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })
  it('refuses plain http except to the local machine', async () => {
    const f = ok()
    expect(await sendTelemetry(client(), '1.2.3', { url: 'http://stats.example.com/e', fetchImpl: f as any })).toBe(false)
    expect(f).not.toHaveBeenCalled()
    expect(await sendTelemetry(client(), '1.2.3', { url: 'http://localhost:8788/e', fetchImpl: f as any })).toBe(true)
  })
  it('does not send a report that fails the schema', async () => {
    const f = ok()
    expect(await sendTelemetry({ ...client(), sessions: -4 }, '1.2.3', { url: 'https://s.example.com/e', fetchImpl: f as any })).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })
  it('reports false for a refusal, a network error and a timeout, without throwing', async () => {
    const url = 'https://s.example.com/e'
    expect(await sendTelemetry(client(), '1', { url, fetchImpl: (async () => new Response('no', { status: 500 })) as any })).toBe(false)
    expect(await sendTelemetry(client(), '1', { url, fetchImpl: (async () => { throw new Error('offline') }) as any })).toBe(false)
    expect(await sendTelemetry(client(), '1', { url, timeoutMs: 20, fetchImpl: ((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted'))))) as any })).toBe(false)
  })
  it('hostFields maps the platform to a family and keeps only a coarse architecture', () => {
    expect(hostFields('1', 'darwin', 'arm64')).toMatchObject({ os: 'mac', arch: 'arm64' })
    expect(hostFields('1', 'win32', 'x64').os).toBe('windows')
    expect(hostFields('1', 'linux', 'x64').os).toBe('linux')
    expect(hostFields('1', 'freebsd', 'x64').os).toBe('other')
    expect(hostFields('1.0 beta!', 'linux', 'x64').app).toBe('1.0beta')
  })
  it('reads the endpoint from TUSKA_TELEMETRY_URL, where empty means off', () => {
    expect(telemetryUrl({ TUSKA_TELEMETRY_URL: ' https://a.example/e ' })).toBe('https://a.example/e')
    expect(telemetryUrl({ TUSKA_TELEMETRY_URL: '' })).toBe('')
  })
  it('uses the built-in endpoint only when asked to (the released app), never in a development run', () => {
    expect(telemetryUrl({}, true)).toBe(DEFAULT_TELEMETRY_URL)
    expect(telemetryUrl({}, false)).toBe('')
    // A deliberate override still works in development, for testing the Worker.
    expect(telemetryUrl({ TUSKA_TELEMETRY_URL: 'http://localhost:8788/e' }, false)).toBe('http://localhost:8788/e')
  })
  it('a development run sends nothing even though a built-in endpoint exists', async () => {
    const f = ok()
    const saved = process.env.TUSKA_TELEMETRY_URL
    delete process.env.TUSKA_TELEMETRY_URL
    try { expect(await sendTelemetry(client(), '1.2.3', { useDefault: false, fetchImpl: f as any })).toBe(false) } finally { if (saved !== undefined) process.env.TUSKA_TELEMETRY_URL = saved }
    expect(f).not.toHaveBeenCalled()
  })
})

describe('local counting', () => {
  beforeEach(() => { resetTelemetry(Date.UTC(2026, 11, 1)); telemetryEnabled.value = true })

  it('starts empty, dated from the day it began', () => {
    expect(currentCounters()).toMatchObject({ since: '2026-12-01', sessions: 0, tasksCreated: 0, messagesPerTask: [], features: {} })
  })
  it('counts each kind of thing', () => {
    noteSession(); noteSession(); noteActiveMinute(); noteTaskCreated(); noteWebApp(); noteContribute(); noteRun(); noteEngage(true); noteEngage(false); noteEngage(false)
    noteFeature('project_added'); noteFeature('project_added'); noteFeature('file_edited')
    noteArchived('done', 4, 30.4); noteArchived('archive', 0, 0.2)
    expect(currentCounters()).toMatchObject({
      sessions: 2, activeMinutes: 1, tasksCreated: 1, tasksWebApp: 1, contribute: 1, runs: 1, engage: { sessions: 1, messages: 3 },
      features: { project_added: 2, file_edited: 1 }, archived: { done: 1, archive: 1 }, messagesPerTask: [4, 0], taskMinutes: [30, 0],
    })
  })
  it('leaves the duration out when a task has none recorded (made before it was tracked)', () => {
    noteArchived('archive', 2, undefined)
    expect(currentCounters()).toMatchObject({ messagesPerTask: [2], taskMinutes: [] })
  })
  it('keeps counting while telemetry is switched off', () => {
    telemetryEnabled.value = false
    noteTaskCreated(); noteContribute()
    expect(currentCounters()).toMatchObject({ tasksCreated: 1, contribute: 1 })
  })
  it('repairs damaged saved counters instead of failing', () => {
    const c = repairCounters({ since: 'yesterday', sessions: -3, runs: 'lots', archived: 7, messagesPerTask: [1, 'x', -2, 3.5, 4], features: { project_added: 2, spy: 9 }, engage: null }, Date.UTC(2026, 11, 5))
    expect(c).toMatchObject({ since: '2026-12-05', sessions: 0, runs: 0, archived: { done: 0, archive: 0 }, messagesPerTask: [1, 4], features: { project_added: 2 }, engage: { sessions: 0, messages: 0 } })
    expect(repairCounters(null).sessions).toBe(0)
    expect(repairCounters('nonsense').sessions).toBe(0)
  })
})

describe('building and sending a report', () => {
  const now = Date.UTC(2026, 11, 6, 15, 30)
  beforeEach(() => { resetTelemetry(Date.UTC(2026, 11, 1)); telemetryEnabled.value = true })

  it('builds a report that passes the schema once the host adds its fields', () => {
    noteSession(); noteTaskCreated(); noteArchived('done', 2, 15); noteFeature('issue_picked')
    const { report } = buildReport(3, now)
    expect(report).toMatchObject({ start: '2026-12-01', end: '2026-12-06', projects: 3, sessions: 1, tasksCreated: 1, archived: { done: 1, archive: 0 }, messagesPerTask: [2], taskMinutes: [15], features: { issue_picked: 1 } })
    expect(report.id).toMatch(/^[0-9a-f]{32}$/)
    expect(validateReport({ v: 1, ...hostFields('1.0.0'), ...report })).toBeDefined()
  })
  it('gives each report its own id', () => { expect(buildReport(0, now).report.id).not.toBe(buildReport(0, now).report.id) })
  it('carries no more than the latest MAX_LIST per-task entries', () => {
    for (let i = 0; i < MAX_LIST + 30; i++) noteArchived('archive', i, i)
    const { report } = buildReport(0, now)
    expect(report.messagesPerTask).toHaveLength(MAX_LIST)
    expect(report.messagesPerTask.at(-1)).toBe(MAX_LIST + 29)
    expect(validateReport({ v: 1, ...hostFields('1.0.0'), ...report })).toBeDefined()
  })
  it('forgets exactly what was accepted, and keeps anything counted while the send was in flight', async () => {
    noteSession(); noteTaskCreated(); noteArchived('archive', 3, 20); noteFeature('project_added'); noteEngage(true)
    const send = vi.fn(async () => { noteTaskCreated(); noteArchived('done', 1, 5); noteFeature('project_added'); return true })
    expect(await sendNow({ projectCount: () => 1, send, now: () => now })).toBe(true)
    expect(currentCounters()).toMatchObject({ since: '2026-12-06', sessions: 0, tasksCreated: 1, archived: { done: 1, archive: 0 }, messagesPerTask: [1], taskMinutes: [5], features: { project_added: 1 }, engage: { sessions: 0, messages: 0 } })
    expect(isDue(now + 1000)).toBe(false)
    expect(isDue(now + DAY_MS)).toBe(true)
  })
  it('keeps everything when the send fails, however it fails', async () => {
    noteSession(); noteArchived('done', 2, 9)
    expect(await sendNow({ projectCount: () => 1, send: async () => false, now: () => now })).toBe(false)
    expect(await sendNow({ projectCount: () => 1, send: async () => { throw new Error('boom') }, now: () => now })).toBe(false)
    expect(currentCounters()).toMatchObject({ sessions: 1, archived: { done: 1, archive: 0 }, messagesPerTask: [2], taskMinutes: [9], since: '2026-12-01' })
    expect(isDue(now)).toBe(true)
  })
  it('does not send, or forget anything, when the user has opted out', async () => {
    noteSession()
    telemetryEnabled.value = false
    const send = vi.fn(async () => true)
    expect(await sendNow({ projectCount: () => 1, send, now: () => now })).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(currentCounters().sessions).toBe(1)
  })
  it('never has two sends in flight at once', async () => {
    let release!: (v: boolean) => void
    const send = vi.fn(() => new Promise<boolean>((r) => { release = r }))
    const first = sendNow({ projectCount: () => 0, send, now: () => now })
    expect(await sendNow({ projectCount: () => 0, send, now: () => now })).toBe(false)
    release(true)
    expect(await first).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('the schedule', () => {
  beforeEach(() => { vi.useFakeTimers(); resetTelemetry(Date.UTC(2026, 11, 1)); telemetryEnabled.value = true })
  const afterEach_ = () => vi.useRealTimers()

  it('counts the launch, sends a few seconds later, then not again until a day has passed', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 6, 9))
    const send = vi.fn(async () => true)
    const stop = startTelemetry({ projectCount: () => 2, send, inUse: () => true })
    expect(currentCounters().sessions).toBe(1)
    await vi.advanceTimersByTimeAsync(4000)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(23 * 60 * 60_000)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(61 * 60_000)
    expect(send).toHaveBeenCalledTimes(2) // a day on, with the app still open
    stop(); afterEach_()
  })
  it('counts only the minutes the window is in use', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 6, 9))
    let inUse = true
    const stop = startTelemetry({ projectCount: () => 0, send: async () => false, inUse: () => inUse })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    inUse = false
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(currentCounters().activeMinutes).toBe(3)
    stop(); afterEach_()
  })
  it('backs off after a failure instead of retrying every minute, and sends once the host accepts', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 6, 9))
    let accept = false
    const send = vi.fn(async () => accept)
    const stop = startTelemetry({ projectCount: () => 0, send, inUse: () => false })
    await vi.advanceTimersByTimeAsync(4000)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(send).toHaveBeenCalledTimes(1) // still inside the first back-off
    accept = true
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(currentCounters().sessions).toBe(0)
    stop(); afterEach_()
  })
  it('does not send while opted out, and sends as soon as the user opts back in', async () => {
    vi.setSystemTime(Date.UTC(2026, 11, 6, 9))
    telemetryEnabled.value = false
    const send = vi.fn(async () => true)
    const stop = startTelemetry({ projectCount: () => 0, send, inUse: () => false })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(send).not.toHaveBeenCalled()
    expect(currentCounters().sessions).toBe(1) // still counted locally
    telemetryEnabled.value = true
    await vi.advanceTimersByTimeAsync(10)
    expect(send).toHaveBeenCalledTimes(1)
    stop(); afterEach_()
  })
})
