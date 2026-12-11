import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

/**
 * What the app keeps in the renderer's localStorage (see "Two places for state" in docs/architecture.md): the keys, the
 * stored formats, and that a value written in one session is read back in the next. Each module is imported afresh over
 * the same fake storage to stand for a restart. The stored formats are what existing installs have, so they must not change.
 */

let store: Map<string, string>
const fakeStorage = (): Storage => ({
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size },
})

beforeEach(() => { store = new Map(); vi.stubGlobal('localStorage', fakeStorage()); vi.resetModules() })
afterEach(() => vi.unstubAllGlobals())

const settings = () => import('../../src/model/settings')
const flush = () => nextTick()

describe('uiPrefs helpers', () => {
  it('round-trips strings, JSON and string sets', async () => {
    const p = await import('../../src/model/uiPrefs')
    expect(p.readPref('tuska.x')).toBeUndefined()
    p.writePref('tuska.x', 'hello')
    expect(store.get('tuska.x')).toBe('hello')
    expect(p.readPref('tuska.x')).toBe('hello')
    p.writeJsonPref('tuska.j', { a: [1, 2] })
    expect(store.get('tuska.j')).toBe('{"a":[1,2]}')
    expect(p.readJsonPref('tuska.j')).toEqual({ a: [1, 2] })
    p.writeJsonPref('tuska.s', ['a', 'b'])
    expect([...p.readStringSetPref('tuska.s')]).toEqual(['a', 'b'])
  })

  it('treats damaged values as absent', async () => {
    const p = await import('../../src/model/uiPrefs')
    store.set('tuska.bad', '{nope')
    expect(p.readJsonPref('tuska.bad')).toBeUndefined()
    store.set('tuska.s', '[1,"a",null,{"x":1},"b"]')
    expect([...p.readStringSetPref('tuska.s')]).toEqual(['a', 'b'])
    store.set('tuska.s', '{"not":"a list"}')
    expect(p.readStringSetPref('tuska.s').size).toBe(0)
  })

  it('never throws when storage is unavailable', async () => {
    const broken = () => { throw new Error('denied') }
    vi.stubGlobal('localStorage', { getItem: broken, setItem: broken, removeItem: broken })
    const p = await import('../../src/model/uiPrefs')
    expect(p.readPref('tuska.x')).toBeUndefined()
    expect(p.readJsonPref('tuska.x')).toBeUndefined()
    expect(p.readStringSetPref('tuska.x').size).toBe(0)
    expect(() => { p.writePref('tuska.x', '1'); p.writeJsonPref('tuska.x', 1) }).not.toThrow()
  })
})

// One row per central setting: change it, check what is stored, and check a restart reads the same value back.
type S = Awaited<ReturnType<typeof settings>>
const rows: { name: string; key: string; change: (s: S) => void; raw: string; read: (s: S) => unknown; value: unknown }[] = [
  { name: 'theme', key: 'tuska.theme', change: (s) => { s.theme.value = 'vdu' }, raw: 'vdu', read: (s) => s.theme.value, value: 'vdu' },
  { name: 'sound on finish', key: 'tuska.soundOnFinish', change: (s) => { s.soundOnFinish.value = true }, raw: 'true', read: (s) => s.soundOnFinish.value, value: true },
  { name: 'auto-fetch minutes', key: 'tuska.autoFetchMinutes', change: (s) => { s.autoFetchMinutes.value = 30 }, raw: '30', read: (s) => s.autoFetchMinutes.value, value: 30 },
  { name: 'fast install', key: 'tuska.fastInstall', change: (s) => { s.fastInstall.value = false }, raw: 'false', read: (s) => s.fastInstall.value, value: false },
  { name: 'engage prompts', key: 'tuska.engagePrompts', change: (s) => { s.engagePrompts.value.instructions = 'Be brief' }, raw: '{"instructions":"Be brief"}', read: (s) => s.engagePrompts.value, value: { instructions: 'Be brief' } },
  { name: 'prompts', key: 'tuska.prompts', change: (s) => { s.prompts.value.upload = 'Ship it' }, raw: '{"upload":"Ship it","instructions":""}', read: (s) => s.prompts.value, value: { upload: 'Ship it', instructions: '' } },
  { name: 'review prompt', key: 'tuska.reviewPrompt', change: (s) => { s.reviewPrompt.value.text = 'Review it' }, raw: '"Review it"', read: (s) => s.reviewPrompt.value.text, value: 'Review it' },
  { name: 'verification', key: 'tuska.verification', change: (s) => { s.verification.value.enabled = false }, raw: '{"enabled":false,"text":""}', read: (s) => s.verification.value, value: { enabled: false, text: '' } },
  { name: 'coding agent', key: 'tuska.harness', change: (s) => { s.defaultHarness.value = 'codex' }, raw: 'codex', read: (s) => s.defaultHarness.value, value: 'codex' },
  { name: 'model and effort', key: 'tuska.ai', change: (s) => { s.aiDefaults.value.model = 'opus'; s.aiDefaults.value.effort = 'high' }, raw: '{"model":"opus","effort":"high"}', read: (s) => s.aiDefaults.value, value: { model: 'opus', effort: 'high' } },
  { name: "Claude's default model", key: 'tuska.claudeDefaultModel', change: (s) => { s.claudeDefaultModel.value = 'opus' }, raw: 'opus', read: (s) => s.claudeDefaultModel.value, value: 'opus' },
  { name: "Claude's default effort", key: 'tuska.claudeDefaultEffort', change: (s) => { s.claudeDefaultEffort.value = 'high' }, raw: 'high', read: (s) => s.claudeDefaultEffort.value, value: 'high' },
  { name: 'tools', key: 'tuska.tools', change: (s) => { s.tools.value.terminalCommand = 'xterm -e {path}' }, raw: '{"terminalCommand":"xterm -e {path}"}', read: (s) => s.tools.value, value: { terminalCommand: 'xterm -e {path}' } },
]

describe('central settings are remembered across restarts', () => {
  it.each(rows)('$name', async ({ key, change, raw, read, value }) => {
    const first = await settings()
    change(first)
    await flush()
    expect(store.get(key)).toBe(raw)

    vi.resetModules()
    expect(read(await settings())).toEqual(value)
  })

  it('starts from the defaults on a fresh profile', async () => {
    const s = await settings()
    expect(s.theme.value).toBe('light')
    expect(s.soundOnFinish.value).toBe(false)
    expect(s.autoFetchMinutes.value).toBe(s.DEFAULT_AUTO_FETCH_MINUTES)
    expect(s.fastInstall.value).toBe(true)
    expect(s.engagePrompts.value).toEqual({})
    expect(s.prompts.value).toEqual(s.DEFAULT_PROMPTS)
    expect(s.reviewPrompt.value.text).toBe('')
    expect(s.verification.value).toEqual({ enabled: true, text: '' })
    expect(s.defaultHarness.value).toBe('claude')
    expect(s.aiDefaults.value).toEqual(s.INITIAL_AI)
    expect(s.claudeDefaultModel.value).toBe('')
    expect(s.claudeDefaultEffort.value).toBe('')
    expect(s.tools.value).toEqual({ terminalCommand: '' })
  })

  it('falls back to the defaults for damaged or invalid stored values', async () => {
    for (const k of ['theme', 'autoFetchMinutes', 'engagePrompts', 'prompts', 'reviewPrompt', 'verification', 'harness', 'ai', 'claudeDefaultEffort', 'tools']) store.set(`tuska.${k}`, '{broken')
    store.set('tuska.theme', 'pink')
    store.set('tuska.harness', 'hal9000')
    store.set('tuska.claudeDefaultEffort', 'extreme')
    const s = await settings()
    expect(s.theme.value).toBe('light')
    expect(s.autoFetchMinutes.value).toBe(s.DEFAULT_AUTO_FETCH_MINUTES)
    expect(s.engagePrompts.value).toEqual({})
    expect(s.prompts.value).toEqual(s.DEFAULT_PROMPTS)
    expect(s.reviewPrompt.value.text).toBe('')
    expect(s.verification.value).toEqual({ enabled: true, text: '' })
    expect(s.defaultHarness.value).toBe('claude')
    expect(s.aiDefaults.value).toEqual(s.INITIAL_AI)
    expect(s.claudeDefaultEffort.value).toBe('')
    expect(s.tools.value).toEqual({ terminalCommand: '' })
  })

  it('keeps only valid parts of partly valid stored values', async () => {
    store.set('tuska.autoFetchMinutes', '-5')
    store.set('tuska.engagePrompts', '{"instructions":"ok","starter":42}')
    store.set('tuska.prompts', '{"upload":"mine","instructions":7}')
    store.set('tuska.ai', '{"model":"opus","effort":"extreme"}')
    const s = await settings()
    expect(s.autoFetchMinutes.value).toBe(s.DEFAULT_AUTO_FETCH_MINUTES)
    expect(s.engagePrompts.value).toEqual({ instructions: 'ok' })
    expect(s.prompts.value).toEqual({ upload: 'mine', instructions: '' })
    expect(s.aiDefaults.value).toEqual({ model: 'opus', effort: '' })
  })

  it('works, for the session, when storage refuses everything', async () => {
    const broken = () => { throw new Error('denied') }
    vi.stubGlobal('localStorage', { getItem: broken, setItem: broken, removeItem: broken })
    const s = await settings()
    expect(s.theme.value).toBe('light')
    s.theme.value = 'dark'
    s.autoFetchMinutes.value = 5
    await flush()
    expect(s.theme.value).toBe('dark')
    expect(s.autoFetchMinutes.value).toBe(5)
  })
})

describe('language', () => {
  it('is remembered', async () => {
    const i = await import('../../src/i18n')
    i.locale.value = 'de'
    await flush()
    expect(store.get('tuska.locale')).toBe('de')
    vi.resetModules()
    expect((await import('../../src/i18n')).locale.value).toBe('de')
  })
})

describe('slash commands', () => {
  it('the last list Claude reported is kept, and bad stored data gives the built-ins', async () => {
    const m = await import('../../src/model/slashCommands')
    m.noteInit({ commands: { names: ['compact', 'my-skill'], descriptions: { 'my-skill': 'Does a thing' } } })
    expect(JSON.parse(store.get('tuska.slashCommands')!).map((c: { name: string }) => c.name)).toEqual(['compact', 'my-skill'])
    vi.resetModules()
    const again = await import('../../src/model/slashCommands')
    expect(again.slashCommands.value.map((c) => c.name)).toEqual(['compact', 'my-skill'])

    store.set('tuska.slashCommands', '{broken')
    vi.resetModules()
    expect((await import('../../src/model/slashCommands')).slashCommands.value).toEqual(again.FALLBACK_COMMANDS)
  })
})

describe('"Done" timing override', () => {
  it('reads tuska.ci-timing, with defaults for anything missing or invalid', async () => {
    const f = await import('../../src/model/finish')
    expect(f.loadFinishTiming()).toEqual(f.DEFAULT_FINISH_TIMING)
    store.set('tuska.ci-timing', '{"pollMs":50,"noCiGraceMs":"soon"}')
    expect(f.loadFinishTiming()).toEqual({ pollMs: 50, noCiGraceMs: f.DEFAULT_FINISH_TIMING.noCiGraceMs })
    store.set('tuska.ci-timing', '{broken')
    expect(f.loadFinishTiming()).toEqual(f.DEFAULT_FINISH_TIMING)
  })
})

describe('telemetry', () => {
  it('keeps its counts across restarts, and the opt-out and the last send time', async () => {
    const t = await import('../../src/model/telemetry')
    t.noteSession(); t.noteSession(); t.noteTaskCreated()
    expect(JSON.parse(store.get('tuska.telemetry')!)).toMatchObject({ sessions: 2, tasksCreated: 1 })
    t.telemetryEnabled.value = false
    await flush()
    expect(store.get('tuska.telemetry.enabled')).toBe('false')

    vi.resetModules()
    const again = await import('../../src/model/telemetry')
    expect(again.currentCounters()).toMatchObject({ sessions: 2, tasksCreated: 1 })
    expect(again.telemetryEnabled.value).toBe(false)
  })

  it('records when counts were last sent, and forgets it on reset', async () => {
    const t = await import('../../src/model/telemetry')
    t.telemetryEnabled.value = true
    t.noteSession()
    expect(await t.sendNow({ projectCount: () => 1, send: async () => true, now: () => 1_700_000_000_000 })).toBe(true)
    expect(store.get('tuska.telemetry.lastSent')).toBe('1700000000000')
    expect(t.currentCounters().sessions).toBe(0)
    t.resetTelemetry()
    expect(store.has('tuska.telemetry.lastSent')).toBe(false)
  })

  it('repairs damaged stored counts', async () => {
    store.set('tuska.telemetry', '{"sessions":"lots","tasksCreated":3}')
    const t = await import('../../src/model/telemetry')
    expect(t.currentCounters()).toMatchObject({ sessions: 0, tasksCreated: 3 })
    store.set('tuska.telemetry', '{broken')
    vi.resetModules()
    expect((await import('../../src/model/telemetry')).currentCounters().sessions).toBe(0)
  })
})
