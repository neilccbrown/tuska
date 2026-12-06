/**
 * The anonymous usage report, and the one place that says what may be in it. It is shared by the app (which refuses to
 * send anything that does not pass) and by the stats Worker (which refuses to store anything that does not pass), so
 * neither side can drift into carrying more than is documented in Settings > Telemetry.
 *
 * Nothing here identifies a person or an installation: there is no install id, no project, task or file name, no free
 * text, no path and no exact time. A report id exists only so a retried send is not counted twice.
 *
 * Pure (no Node or DOM imports) so the Worker can bundle it.
 */

/** The counted features. A fixed list: a report carrying any other key is rejected. */
export const TELEMETRY_FEATURES = ['project_added', 'project_removed', 'task_unarchived', 'issue_picked', 'file_edited'] as const
export type TelemetryFeature = (typeof TELEMETRY_FEATURES)[number]

/** Most entries in a per-task list; older ones are dropped. */
export const MAX_LIST = 200

/** What the interface can say about itself. The host adds the app version, operating system and architecture. */
export interface ClientReport {
  /** Random per report, used only to ignore a retried send. */
  id: string
  /** The days (UTC, YYYY-MM-DD) the counts cover. */
  start: string
  end: string
  lang: string
  theme: 'light' | 'dark'
  /** How many projects the user has now (not a change). */
  projects: number
  /** App launches. */
  sessions: number
  /** Minutes the window was in use (visible and focused). */
  activeMinutes: number
  tasksCreated: number
  /** Tasks set up as web apps (a dev server was possible). */
  tasksWebApp: number
  /** Tasks archived, by how: the Done button, or the archive action. */
  archived: { done: number; archive: number }
  /** One entry per archived task: how many prompts the user sent it. */
  messagesPerTask: number[]
  /** One entry per archived task: minutes from creation to archive. */
  taskMinutes: number[]
  /** Times the Contribute button was used. */
  contribute: number
  /** Engage conversations started, and messages sent in Engage. */
  engage: { sessions: number; messages: number }
  /** Times the Run button ran a project. */
  runs: number
  features: Partial<Record<TelemetryFeature, number>>
}

export type OsFamily = 'mac' | 'windows' | 'linux' | 'other'

export interface TelemetryReport extends ClientReport {
  /** Schema version, so the Worker can accept older apps. */
  v: 1
  app: string
  os: OsFamily
  arch: string
}

const MAX_COUNT = 1_000_000
const MAX_MINUTES = 60 * 24 * 366 // a task open for a year is the longest worth believing

function count(v: unknown, max = MAX_COUNT): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined
}

function list(v: unknown, max: number): number[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_LIST) return undefined
  const out: number[] = []
  for (const x of v) { const n = count(x, max); if (n === undefined) return undefined; out.push(n) }
  return out
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9-]{8,64}$/
const LANG = /^[a-z]{2,3}$/
const VERSION = /^[0-9A-Za-z.+-]{1,40}$/
const ARCH = /^[a-z0-9_]{1,12}$/

/**
 * Checks an untrusted value against the schema and returns a clean copy (unknown keys dropped), or undefined if any
 * field is missing or out of range. Never throws.
 */
export function validateReport(raw: unknown): TelemetryReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, any>
  if (r.v !== 1) return undefined
  if (typeof r.id !== 'string' || !ID.test(r.id)) return undefined
  if (typeof r.start !== 'string' || !DATE.test(r.start) || typeof r.end !== 'string' || !DATE.test(r.end)) return undefined
  if (typeof r.lang !== 'string' || !LANG.test(r.lang)) return undefined
  if (r.theme !== 'light' && r.theme !== 'dark') return undefined
  if (typeof r.app !== 'string' || !VERSION.test(r.app)) return undefined
  if (!['mac', 'windows', 'linux', 'other'].includes(r.os)) return undefined
  if (typeof r.arch !== 'string' || !ARCH.test(r.arch)) return undefined

  const projects = count(r.projects), sessions = count(r.sessions), activeMinutes = count(r.activeMinutes, MAX_MINUTES)
  const tasksCreated = count(r.tasksCreated), tasksWebApp = count(r.tasksWebApp), contribute = count(r.contribute), runs = count(r.runs)
  const done = count(r.archived?.done), archive = count(r.archived?.archive)
  const engageSessions = count(r.engage?.sessions), engageMessages = count(r.engage?.messages)
  const messagesPerTask = list(r.messagesPerTask, MAX_COUNT), taskMinutes = list(r.taskMinutes, MAX_MINUTES)
  if ([projects, sessions, activeMinutes, tasksCreated, tasksWebApp, contribute, runs, done, archive, engageSessions, engageMessages].some((n) => n === undefined)) return undefined
  if (!messagesPerTask || !taskMinutes) return undefined

  const features: TelemetryReport['features'] = {}
  if (!r.features || typeof r.features !== 'object' || Array.isArray(r.features)) return undefined
  for (const [k, v] of Object.entries(r.features)) {
    const n = count(v)
    if (!(TELEMETRY_FEATURES as readonly string[]).includes(k) || n === undefined) return undefined
    features[k as TelemetryFeature] = n
  }

  return {
    v: 1, id: r.id, start: r.start, end: r.end, lang: r.lang, theme: r.theme, app: r.app, os: r.os, arch: r.arch,
    projects: projects!, sessions: sessions!, activeMinutes: activeMinutes!, tasksCreated: tasksCreated!, tasksWebApp: tasksWebApp!,
    archived: { done: done!, archive: archive! }, messagesPerTask, taskMinutes, contribute: contribute!,
    engage: { sessions: engageSessions!, messages: engageMessages! }, runs: runs!, features,
  }
}
