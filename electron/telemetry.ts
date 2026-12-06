import process from 'node:process'
import { validateReport, type ClientReport, type OsFamily, type TelemetryReport } from './telemetrySchema'

/**
 * Where anonymous usage reports go: the stats Worker's `/e` endpoint (see stats-worker/). Empty means "nowhere": the
 * app then keeps counting locally and never sends. `TUSKA_TELEMETRY_URL` overrides it (an empty value turns sending off).
 */
export const DEFAULT_TELEMETRY_URL = 'https://stats.tuska.uk/e'

/**
 * The endpoint to use. The built-in one is only for the released app (`useDefault`): a development run (the dev server,
 * `npm run dogfood`, or Electron started from source) sends nothing unless `TUSKA_TELEMETRY_URL` is set on purpose, so
 * working on Tuska never adds to the figures.
 */
export function telemetryUrl(env: NodeJS.ProcessEnv = process.env, useDefault = true): string {
  return (env.TUSKA_TELEMETRY_URL ?? (useDefault ? DEFAULT_TELEMETRY_URL : '')).trim()
}

const osFamily = (p: string): OsFamily => (p === 'darwin' ? 'mac' : p === 'win32' ? 'windows' : p === 'linux' ? 'linux' : 'other')

/** What this machine adds to a report: the app version and the coarse platform (never the OS version). */
export function hostFields(version: string, platform = process.platform, arch = process.arch): Pick<TelemetryReport, 'v' | 'app' | 'os' | 'arch'> {
  return { v: 1, app: version.replace(/[^0-9A-Za-z.+-]/g, '').slice(0, 40) || '0', os: osFamily(platform), arch: arch.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 12) || 'unknown' }
}

/**
 * Sends one report. Resolves true only when the Worker accepted it (so the interface may forget those counts); false for
 * anything else: no endpoint configured, a report that fails the schema, a network error, a timeout or a refusal.
 * Never throws, never retries (the interface tries again later), never sends cookies or credentials.
 */
export async function sendTelemetry(raw: unknown, version: string, opts: { url?: string; useDefault?: boolean; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const url = opts.url ?? telemetryUrl(process.env, opts.useDefault ?? true)
  const secure = /^https:\/\//i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url) // plain http only for a local test Worker
  if (!url || !secure) return false
  const report = validateReport({ ...(raw as ClientReport), ...hostFields(version) })
  if (!report) return false
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    })
    return res.ok
  } catch { return false }
}
