import { ref, watch } from 'vue'
import { TELEMETRY_FEATURES, MAX_LIST, type ClientReport, type TelemetryFeature } from '../../electron/telemetrySchema'
import { locale } from '../i18n'
import { theme } from './settings'

/**
 * Anonymous usage statistics. The app counts a handful of things locally (always, whatever the user chose), and, unless
 * the user has opted out, sends the counts to the project's stats Worker at most once a day, then forgets what was sent.
 *
 * There is deliberately no install id, so reports cannot be linked to each other or to a person. What a report may
 * contain is fixed in electron/telemetrySchema.ts, and Settings > Telemetry describes it in words.
 */

const COUNTERS_KEY = 'tuska.telemetry'
const ENABLED_KEY = 'tuska.telemetry.enabled'
const SENT_KEY = 'tuska.telemetry.lastSent'

export const DAY_MS = 24 * 60 * 60 * 1000
/** Local lists are kept a little longer than a report carries, so one busy day never costs a task its place. */
const KEEP = 5 * MAX_LIST

export interface Counters {
  /** The day (UTC, YYYY-MM-DD) these counts began. */
  since: string
  sessions: number
  activeMinutes: number
  tasksCreated: number
  tasksWebApp: number
  archived: { done: number; archive: number }
  messagesPerTask: number[]
  taskMinutes: number[]
  contribute: number
  engage: { sessions: number; messages: number }
  runs: number
  features: Partial<Record<TelemetryFeature, number>>
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function emptyCounters(now = Date.now()): Counters {
  return { since: day(now), sessions: 0, activeMinutes: 0, tasksCreated: 0, tasksWebApp: 0, archived: { done: 0, archive: 0 }, messagesPerTask: [], taskMinutes: [], contribute: 0, engage: { sessions: 0, messages: 0 }, runs: 0, features: {} }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000_000 ? v : 0)
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0).slice(-KEEP) : [])

/** Reads saved counters, keeping what is usable: a damaged or hand-edited value never stops the app or a report. */
export function repairCounters(raw: unknown, now = Date.now()): Counters {
  const out = emptyCounters(now)
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, any>
  if (typeof r.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.since)) out.since = r.since
  out.sessions = num(r.sessions); out.activeMinutes = num(r.activeMinutes); out.tasksCreated = num(r.tasksCreated); out.tasksWebApp = num(r.tasksWebApp)
  out.archived = { done: num(r.archived?.done), archive: num(r.archived?.archive) }
  out.messagesPerTask = nums(r.messagesPerTask); out.taskMinutes = nums(r.taskMinutes)
  out.contribute = num(r.contribute); out.runs = num(r.runs)
  out.engage = { sessions: num(r.engage?.sessions), messages: num(r.engage?.messages) }
  if (r.features && typeof r.features === 'object') for (const f of TELEMETRY_FEATURES) { const n = num(r.features[f]); if (n) out.features[f] = n }
  return out
}

function loadCounters(): Counters {
  try { return repairCounters(JSON.parse(localStorage.getItem(COUNTERS_KEY) ?? 'null')) } catch { return emptyCounters() }
}

let counters = loadCounters()

function save() {
  try { localStorage.setItem(COUNTERS_KEY, JSON.stringify(counters)) } catch { /* storage unavailable: the counts stay in memory */ }
}

function loadEnabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== 'false' } catch { return true }
}

/** Whether counts are sent. On by default; the user can opt out in Settings > Telemetry. Counting locally goes on either way. */
export const telemetryEnabled = ref<boolean>(loadEnabled())

watch(telemetryEnabled, (v) => {
  try { localStorage.setItem(ENABLED_KEY, String(v)) } catch { /* keep for this session only */ }
})

function loadLastSent(): number {
  try { const n = Number(localStorage.getItem(SENT_KEY)); return Number.isFinite(n) && n > 0 ? n : 0 } catch { return 0 }
}
let lastSent = loadLastSent()

// ---- Counting ----

const push = (list: number[], n: number) => { list.push(Math.max(0, Math.round(n))); if (list.length > KEEP) list.splice(0, list.length - KEEP) }

export function noteSession() { counters.sessions++; save() }
export function noteActiveMinute() { counters.activeMinutes++; save() }
export function noteTaskCreated() { counters.tasksCreated++; save() }
export function noteWebApp() { counters.tasksWebApp++; save() }
export function noteContribute() { counters.contribute++; save() }
export function noteRun() { counters.runs++; save() }
export function noteFeature(f: TelemetryFeature) { counters.features[f] = (counters.features[f] ?? 0) + 1; save() }

/** A task was archived: `via` is the Done button or the archive action; `prompts` how many the user sent; `minutes` its age (unknown for older tasks). */
export function noteArchived(via: 'done' | 'archive', prompts: number, minutes?: number) {
  counters.archived[via]++
  push(counters.messagesPerTask, prompts)
  if (minutes !== undefined && Number.isFinite(minutes)) push(counters.taskMinutes, minutes)
  save()
}

/** A message was sent in Engage; `first` when it began a new conversation. */
export function noteEngage(first: boolean) {
  if (first) counters.engage.sessions++
  counters.engage.messages++
  save()
}

/** The counts as they stand (a copy), for tests and for building a report. */
export const currentCounters = (): Counters => JSON.parse(JSON.stringify(counters))

/** Forgets all counts and the last send time. */
export function resetTelemetry(now = Date.now()) { counters = emptyCounters(now); lastSent = 0; save(); try { localStorage.removeItem(SENT_KEY) } catch { /* nothing to remove */ } }

// ---- Reporting ----

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** What a report would carry now, and how much of each local list it covers (so exactly that can be forgotten once sent). */
export function buildReport(projectCount: number, now = Date.now()): { report: ClientReport; covered: { messagesPerTask: number; taskMinutes: number } } {
  const c = counters
  return {
    report: {
      id: randomId(), start: c.since, end: day(now), lang: locale.value, theme: theme.value === 'light' ? 'light' : 'dark', projects: projectCount,
      sessions: c.sessions, activeMinutes: c.activeMinutes, tasksCreated: c.tasksCreated, tasksWebApp: c.tasksWebApp,
      archived: { ...c.archived }, messagesPerTask: c.messagesPerTask.slice(-MAX_LIST), taskMinutes: c.taskMinutes.slice(-MAX_LIST),
      contribute: c.contribute, engage: { ...c.engage }, runs: c.runs, features: { ...c.features },
    },
    covered: { messagesPerTask: c.messagesPerTask.length, taskMinutes: c.taskMinutes.length },
  }
}

/** Takes a sent report's counts off the running totals, leaving anything counted while it was in flight. */
function forget(sent: ClientReport, covered: { messagesPerTask: number; taskMinutes: number }, now: number) {
  const c = counters
  c.sessions -= sent.sessions; c.activeMinutes -= sent.activeMinutes; c.tasksCreated -= sent.tasksCreated; c.tasksWebApp -= sent.tasksWebApp
  c.archived.done -= sent.archived.done; c.archived.archive -= sent.archived.archive
  c.contribute -= sent.contribute; c.runs -= sent.runs; c.engage.sessions -= sent.engage.sessions; c.engage.messages -= sent.engage.messages
  c.messagesPerTask.splice(0, covered.messagesPerTask); c.taskMinutes.splice(0, covered.taskMinutes)
  for (const f of TELEMETRY_FEATURES) { const left = (c.features[f] ?? 0) - (sent.features[f] ?? 0); if (left > 0) c.features[f] = left; else delete c.features[f] }
  c.since = day(now)
}

export interface TelemetryDeps {
  projectCount: () => number
  /** Hands a report to the host; true only if it was accepted. */
  send: (report: ClientReport) => Promise<boolean>
  /** Whether the user is at the window (visible and focused); only then does a minute count as active. */
  inUse: () => boolean
  now?: () => number
}

let inFlight = false

/** Sends the counts now, if telemetry is on. Resolves true if they were accepted (and so forgotten). Never throws. */
export async function sendNow(deps: Pick<TelemetryDeps, 'projectCount' | 'send' | 'now'>): Promise<boolean> {
  if (!telemetryEnabled.value || inFlight) return false
  inFlight = true
  try {
    const now = (deps.now ?? Date.now)()
    const { report, covered } = buildReport(deps.projectCount(), now)
    let accepted = false
    try { accepted = await deps.send(report) } catch { /* the host could not be reached: keep the counts */ }
    if (!accepted) return false
    forget(report, covered, now)
    lastSent = now
    try { localStorage.setItem(SENT_KEY, String(now)) } catch { /* it would be sent again sooner than a day, at worst */ }
    save()
    return true
  } finally { inFlight = false }
}

/** A report is due on launch and then once a day while the app stays open. */
export const isDue = (now: number) => now - lastSent >= DAY_MS

const RETRY_START_MS = 5 * 60_000
const RETRY_MAX_MS = 6 * 60 * 60_000
export const FIRST_CHECK_MS = 3000

/** Counts this launch, then ticks every minute: counts active time, and sends when a report is due (backing off after a failure). */
export function startTelemetry(deps: TelemetryDeps): () => void {
  const clock = deps.now ?? Date.now
  let retryAt = 0
  let backoff = RETRY_START_MS
  const attempt = async () => {
    const now = clock()
    if (!telemetryEnabled.value || !isDue(now) || now < retryAt) return
    if (await sendNow(deps)) backoff = RETRY_START_MS
    else if (telemetryEnabled.value) { retryAt = clock() + backoff; backoff = Math.min(backoff * 2, RETRY_MAX_MS) }
  }
  noteSession()
  const first = setTimeout(() => { void attempt() }, FIRST_CHECK_MS)
  const tick = setInterval(() => { if (deps.inUse()) noteActiveMinute(); void attempt() }, 60_000)
  // Opting back in sends what was counted meanwhile without waiting for the next tick.
  const stopWatching = watch(telemetryEnabled, (on) => { if (on) void attempt() })
  return () => { clearTimeout(first); clearInterval(tick); stopWatching() }
}
