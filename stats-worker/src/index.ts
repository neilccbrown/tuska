import { validateReport, type TelemetryReport } from '../../electron/telemetrySchema'

/**
 * Receives the app's anonymous usage reports (POST /e) and stores them in D1. See README.md.
 *
 * What it keeps: the report's own numbers plus the country Cloudflare worked out for the connection and the UTC day it
 * arrived. What it never touches: the sender's IP address (this code does not read it; keep Workers logs off), any
 * header other than content-length, and any exact time. A report id is kept for a week only, to ignore a retried send.
 */

/** The small part of Cloudflare's D1 binding this Worker uses (so the tests can fake it). */
export interface Db {
  prepare(sql: string): { bind(...values: unknown[]): { run(): Promise<{ meta: { changes: number } }> } }
}
export interface Env { DB: Db }

const MAX_BODY = 16 * 1024
const SEEN_DAYS = 7

const reply = (status: number, text = '') => new Response(text || null, { status, headers: { 'cache-control': 'no-store' } })

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Cloudflare's two-letter country for the connection, or XX if it has none (or something unexpected). */
export function countryOf(req: Request): string {
  const c = (req as Request & { cf?: { country?: unknown } }).cf?.country ?? req.headers.get('cf-ipcountry')
  return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : 'XX'
}

export async function store(db: Db, r: TelemetryReport, country: string, now: number): Promise<'stored' | 'duplicate'> {
  const today = day(now)
  const seen = await db.prepare('INSERT OR IGNORE INTO seen (id, day) VALUES (?, ?)').bind(r.id, today).run()
  if (seen.meta.changes === 0) return 'duplicate'
  await db.prepare('DELETE FROM seen WHERE day < ?').bind(day(now - SEEN_DAYS * 86_400_000)).run()
  await db.prepare(
    `INSERT INTO reports (day, start, end, country, app, os, arch, lang, theme, projects, sessions, active_minutes, tasks_created, tasks_web_app,
       archived_done, archived_archive, contribute, engage_sessions, engage_messages, runs, features, messages_per_task, task_minutes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    today, r.start, r.end, country, r.app, r.os, r.arch, r.lang, r.theme, r.projects, r.sessions, r.activeMinutes, r.tasksCreated, r.tasksWebApp,
    r.archived.done, r.archived.archive, r.contribute, r.engage.sessions, r.engage.messages, r.runs, JSON.stringify(r.features), JSON.stringify(r.messagesPerTask), JSON.stringify(r.taskMinutes),
  ).run()
  return 'stored'
}

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname !== '/e') return reply(404)
  if (req.method !== 'POST') return reply(405)
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return reply(415)
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return reply(413)
  const text = await req.text()
  if (text.length > MAX_BODY) return reply(413)
  let body: unknown
  try { body = JSON.parse(text) } catch { return reply(400, 'invalid json') }
  const report = validateReport(body)
  if (!report) return reply(400, 'invalid report')
  try { await store(env.DB, report, countryOf(req), now) } catch { return reply(500) }
  return reply(204) // a duplicate is answered the same way: the app should forget it either way
}

export default { fetch: (req: Request, env: Env) => handle(req, env) }
