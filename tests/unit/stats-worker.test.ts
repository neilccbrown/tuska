import { describe, expect, it } from 'vitest'
import { countryOf, handle, type Db } from '../../stats-worker/src/index'
import { hostFields } from '../../electron/telemetry'

/** A stand-in for D1 that keeps what the Worker writes. */
function fakeDb() {
  const seen = new Map<string, string>()
  const reports: unknown[][] = []
  const db: Db = {
    prepare: (sql) => ({
      bind: (...v) => ({
        async run() {
          if (sql.startsWith('INSERT OR IGNORE INTO seen')) { const fresh = !seen.has(v[0] as string); if (fresh) seen.set(v[0] as string, v[1] as string); return { meta: { changes: fresh ? 1 : 0 } } }
          if (sql.startsWith('DELETE FROM seen')) { for (const [id, d] of seen) if (d < (v[0] as string)) seen.delete(id); return { meta: { changes: 0 } } }
          if (sql.startsWith('INSERT INTO reports')) { reports.push(v); return { meta: { changes: 1 } } }
          throw new Error(`unexpected SQL: ${sql}`)
        },
      }),
    }),
  }
  return { db, seen, reports }
}

const report = (over: Record<string, unknown> = {}) => ({
  v: 1, ...hostFields('1.2.3', 'linux', 'x64'), id: 'abcdef0123456789', start: '2026-12-01', end: '2026-12-06', lang: 'en', theme: 'dark', projects: 2, sessions: 3, activeMinutes: 90, tasksCreated: 4,
  tasksWebApp: 1, archived: { done: 2, archive: 1 }, messagesPerTask: [3, 5], taskMinutes: [12, 40], contribute: 2, engage: { sessions: 1, messages: 4 }, runs: 3, features: { project_added: 1 }, ...over,
})
const post = (body: unknown, headers: Record<string, string> = {}, path = '/e', method = 'POST') =>
  new Request(`https://stats.example.com${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
const NOW = Date.UTC(2026, 11, 6, 15, 30, 12)

describe('the stats Worker', () => {
  it('stores a valid report with the country and the day, but no exact time, address or id', async () => {
    const { db, reports } = fakeDb()
    const res = await handle(post(report(), { 'cf-ipcountry': 'GB' }), { DB: db }, NOW)
    expect(res.status).toBe(204)
    expect(reports).toHaveLength(1)
    const row = reports[0]
    expect(row.slice(0, 9)).toEqual(['2026-12-06', '2026-12-01', '2026-12-06', 'GB', '1.2.3', 'linux', 'x64', 'en', 'dark'])
    expect(JSON.stringify(row)).not.toContain('abcdef0123456789') // the report id is not kept with the report
    expect(JSON.stringify(row)).not.toContain('15:30')
  })
  it('answers a retried report the same way but stores it once', async () => {
    const { db, reports } = fakeDb()
    expect((await handle(post(report()), { DB: db }, NOW)).status).toBe(204)
    expect((await handle(post(report()), { DB: db }, NOW)).status).toBe(204)
    expect(reports).toHaveLength(1)
  })
  it('forgets report ids after a week', async () => {
    const { db, seen } = fakeDb()
    await handle(post(report({ id: 'oldoldoldold1111' })), { DB: db }, NOW)
    await handle(post(report({ id: 'newnewnewnew2222' })), { DB: db }, NOW + 8 * 86_400_000)
    expect([...seen.keys()]).toEqual(['newnewnewnew2222'])
  })
  it('rejects anything that is not a valid report, and stores nothing', async () => {
    const { db, reports } = fakeDb()
    expect((await handle(post(report({ sessions: -1 })), { DB: db }, NOW)).status).toBe(400)
    expect((await handle(post(report({ features: { evil: 1 } })), { DB: db }, NOW)).status).toBe(400)
    expect((await handle(post('{not json'), { DB: db }, NOW)).status).toBe(400)
    expect((await handle(post([]), { DB: db }, NOW)).status).toBe(400)
    expect(reports).toHaveLength(0)
  })
  it('rejects oversized bodies, other content types, other methods and other paths', async () => {
    const { db } = fakeDb()
    expect((await handle(post(report({ junk: 'x'.repeat(20_000) })), { DB: db }, NOW)).status).toBe(413)
    expect((await handle(post(report(), { 'content-type': 'text/plain' }), { DB: db }, NOW)).status).toBe(415)
    expect((await handle(post(null, {}, '/e', 'GET'), { DB: db }, NOW)).status).toBe(405)
    expect((await handle(post(report(), {}, '/other'), { DB: db }, NOW)).status).toBe(404)
  })
  it('answers 500 (so the app keeps its counts) if the database fails', async () => {
    const broken: Db = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('d1 down') } }) }) }
    expect((await handle(post(report()), { DB: broken }, NOW)).status).toBe(500)
  })
  it('takes the country from Cloudflare, and records XX for anything else', () => {
    expect(countryOf(post({}, { 'cf-ipcountry': 'FR' }))).toBe('FR')
    expect(countryOf(post({}, { 'cf-ipcountry': 'france' }))).toBe('XX')
    expect(countryOf(post({}))).toBe('XX')
  })
})
