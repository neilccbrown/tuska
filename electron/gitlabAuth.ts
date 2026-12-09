/**
 * Signing in to a GitLab from inside Tuska, so its figures and issues are fetched with the user's own access and nobody has
 * to make a token by hand. This is plain OAuth for desktop apps (RFC 8252): the authorization code flow with PKCE in the
 * user's own browser, and a short-lived listener on 127.0.0.1 that catches GitLab's redirect back. It asks only for
 * `read_api`, and needs no client secret.
 *
 * GitLab cannot do OAuth without an application registered on that instance (an "Application ID"). gitlab.com can have a
 * built-in one (BUILT_IN_CLIENT_IDS); for any other instance the user pastes one in once. Anyone with an account can
 * register one under their own profile (no admin needed), and everyone else on that instance can then use the same ID.
 *
 * Tokens are kept per host in one file in the app's data folder, sealed with the OS keychain where the desktop app can
 * (Electron's safeStorage), and are only ever sent to the host that issued them. Access tokens last two hours; they are
 * refreshed when they run out, and each refresh replaces the refresh token too, so refreshes never run side by side.
 */
import crypto from 'node:crypto'
import http from 'node:http'
import { features, isGitLabHost, parseRemote, type Remote } from './detect'
import { loadState, saveState } from './state'

export const GITLAB_SCOPE = 'read_api'
const CALLBACK_PATH = '/gitlab/callback'
const DEFAULT_CALLBACK_PORT = 7745

/**
 * The port GitLab sends the browser back to. It is fixed because the redirect URI is part of the registered application.
 * TUSKA_GITLAB_CALLBACK_PORT is for tests.
 */
export function callbackPort(env: NodeJS.ProcessEnv = process.env): number {
  const p = Number(env.TUSKA_GITLAB_CALLBACK_PORT)
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_CALLBACK_PORT
}

/** The redirect URI to register with the OAuth application. */
export const redirectUri = () => `http://127.0.0.1:${callbackPort()}${CALLBACK_PATH}`

/**
 * Application IDs Tuska ships with, by GitLab address. An Application ID is not a secret (it is in every sign-in link).
 * To add gitlab.com: register an application at https://gitlab.com/-/user_settings/applications with the redirect URI
 * above (port 7745), "Confidential" unticked and only the read_api scope, and put its Application ID here.
 */
export const BUILT_IN_CLIENT_IDS: Record<string, string> = {}

/** How long a started sign-in waits for the browser to come back. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** An access token this close to running out is refreshed before use. */
const REFRESH_EARLY_MS = 60_000
/** GitLab's Application IDs are 64 hex characters; this allows a little more, but nothing that could break out of a URL. */
const CLIENT_ID = /^[A-Za-z0-9_-]{8,128}$/
const LOOPBACK = new Set(['127.0.0.1', 'localhost'])

/** Seals tokens at rest (the desktop app passes Electron's safeStorage). Without one they are stored as plain text, 0600. */
export interface SecretBox {
  available(): boolean
  seal(text: string): string
  open(sealed: string): string
}

interface Tokens { access: string; refresh?: string; expiresAt: number; verifier?: string }
interface HostRecord { clientId?: string; user?: string; tokens?: string; sealed?: boolean }
interface AuthFile { version: 1; hosts: Record<string, HostRecord> }

/** One GitLab as the settings and the sign-in dialog see it. */
export interface GitLabHostAuth {
  /** `https://host[:port]` */
  base: string
  host: string
  signedIn: boolean
  /** The GitLab username, if it could be read when signing in. */
  user?: string
  /** The Application ID that will be used: the one the user gave, else the built-in one. */
  clientId?: string
  /** True if `clientId` is the built-in one. */
  builtInClient: boolean
  /** True while a sign-in is waiting for the browser. */
  waiting: boolean
  /** Why the last sign-in failed or ended, until the next one starts. */
  error?: string
}

export interface GitLabAccounts {
  /** False while GitLab support is switched off (see detect.ts): there is nothing to sign in to. */
  enabled: boolean
  redirectUri: string
  scope: string
  /** GitLabs with a built-in Application ID, so signing in needs no setup. */
  builtIn: string[]
  hosts: GitLabHostAuth[]
}

let config: { file?: string; box?: SecretBox } = {}
let cache: AuthFile | undefined
interface Pending { base: string; host: string; clientId: string; verifier: string; timer: ReturnType<typeof setTimeout> }
const pending = new Map<string, Pending>()
const lastError = new Map<string, string>()
const refreshing = new Map<string, Promise<string | undefined>>()
let server: http.Server | undefined
let listening: Promise<void> | undefined
let generation = 0

/**
 * Where sign-ins are kept, and how. Without a file they live in memory only (until the app quits). Forgets any sign-in
 * that is waiting, so tests can start afresh.
 */
export function configureGitLabAuth(c: { file?: string; box?: SecretBox }) {
  config = c
  cache = undefined
  for (const s of [...pending.keys()]) dropPending(s)
  lastError.clear()
  refreshing.clear()
  generation++
}

/** Changes whenever a sign-in starts working or stops, so answers fetched before it are not reused after. */
export const authGeneration = () => generation

function load(): AuthFile {
  if (cache) return cache
  cache = { version: 1, hosts: {} }
  const text = config.file ? loadState(config.file) : null
  if (text) {
    const j = JSON.parse(text)
    if (j?.hosts && typeof j.hosts === 'object' && !Array.isArray(j.hosts)) cache.hosts = j.hosts
  }
  return cache
}

function save() {
  if (config.file && cache) saveState(config.file, JSON.stringify(cache, null, 2))
}

function readTokens(base: string): Tokens | undefined {
  const r = load().hosts[base]
  if (typeof r?.tokens !== 'string') return undefined
  try {
    const box = config.box
    const text = r.sealed ? (box?.available() ? box.open(r.tokens) : undefined) : r.tokens
    if (!text) return undefined
    const t = JSON.parse(text)
    return typeof t?.access === 'string' && typeof t.expiresAt === 'number' ? t : undefined
  } catch { return undefined } // sealed by another keychain, or damaged: as good as signed out
}

function writeTokens(base: string, t: Tokens | undefined, user?: string) {
  const hosts = load().hosts
  const r = (hosts[base] ??= {})
  if (t) {
    const box = config.box?.available() ? config.box : undefined
    const text = JSON.stringify(t)
    r.tokens = box ? box.seal(text) : text
    r.sealed = !!box
    if (user !== undefined) r.user = user || undefined
  } else {
    delete r.tokens; delete r.sealed; delete r.user
  }
  if (!r.clientId && !r.tokens) delete hosts[base]
  save()
  generation++
}

const clientIdFor = (base: string) => load().hosts[base]?.clientId ?? BUILT_IN_CLIENT_IDS[base]

/** The GitLab an address belongs to: a repository URL (https, ssh or scp-style) or a bare `https://host[:port]`. */
export function gitlabRemote(url: unknown): Remote | undefined {
  if (typeof url !== 'string') return undefined
  const bare = /^(https?:\/\/[^/?#@]+)\/?$/i.exec(url.trim())
  const r = parseRemote(bare ? `${bare[1]}/a/b` : url)
  return r && { ...r, path: bare ? '' : r.path }
}

/** Checks a GitLab address from the renderer: only https (or this machine, for tests), and only a GitLab. */
async function checkRemote(url: unknown): Promise<Remote> {
  if (!features.gitlab) throw new Error('GitLab support is switched off.')
  const r = gitlabRemote(url)
  if (!r) throw new Error('Not a GitLab address')
  if (!r.base.startsWith('https://') && !LOOPBACK.has(r.host)) throw new Error(`Signing in to ${r.host} needs an https:// address, so that nothing can read the sign-in on its way.`)
  if (r.host !== 'gitlab.com' && !(await isGitLabHost(r))) throw new Error(`${r.host} does not look like a GitLab.`)
  return r
}

const b64url = (b: Buffer) => b.toString('base64url')

/**
 * Starts signing in to the GitLab that `url` is on, with `clientId` (remembered for next time) or the one already known.
 * Resolves to the page to open in the browser; the sign-in then finishes on its own when GitLab sends the browser back
 * (see `gitlabAccounts` for how it went). Starting again for the same host replaces a sign-in that is still waiting.
 */
export async function startGitLabSignIn(req: unknown): Promise<{ authorizeUrl: string }> {
  const q = (req ?? {}) as Record<string, unknown>
  if (q.clientId !== undefined && (typeof q.clientId !== 'string' || !CLIENT_ID.test(q.clientId.trim()))) throw new Error('That does not look like an Application ID.')
  const r = await checkRemote(q.url)
  const clientId = typeof q.clientId === 'string' ? q.clientId.trim() : clientIdFor(r.base)
  if (!clientId) throw new Error(`Signing in to ${r.host} needs the Application ID of an OAuth application registered there.`)
  await listen()
  // Replaced, not just dropped: the listener must stay open for the new one.
  for (const [s, p] of pending) if (p.base === r.base) { clearTimeout(p.timer); pending.delete(s) }
  if (typeof q.clientId === 'string' && clientId !== BUILT_IN_CLIENT_IDS[r.base]) {
    ;(load().hosts[r.base] ??= {}).clientId = clientId
    save()
  }
  const verifier = b64url(crypto.randomBytes(32))
  const state = b64url(crypto.randomBytes(24))
  lastError.delete(r.base)
  const timer = setTimeout(() => {
    if (!pending.has(state)) return
    dropPending(state)
    lastError.set(r.base, 'Nothing came back from GitLab in time. Start again to try once more.')
  }, SIGN_IN_TIMEOUT_MS)
  timer.unref?.()
  pending.set(state, { base: r.base, host: r.host, clientId, verifier, timer })
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: GITLAB_SCOPE,
    state,
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
  })
  return { authorizeUrl: `${r.base}/oauth/authorize?${query}` }
}

function dropPending(state: string) {
  const p = pending.get(state)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(state)
  if (!pending.size && server) {
    // Already-open connections finish what they are doing; nothing new is accepted.
    server.close()
    server = undefined
    listening = undefined
  }
}

function listen(): Promise<void> {
  if (listening) return listening
  const s = http.createServer((req, res) => { void onCallback(req, res) })
  server = s
  listening = new Promise<void>((resolve, reject) => {
    s.once('error', (e: NodeJS.ErrnoException) => {
      if (server === s) { server = undefined; listening = undefined }
      reject(e.code === 'EADDRINUSE'
        ? new Error(`Another program is using port ${callbackPort()} on this computer, which is where GitLab sends the browser back to. Close it and try again.`)
        : e)
    })
    s.listen(callbackPort(), '127.0.0.1', () => resolve())
  })
  return listening
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The page the browser shows after GitLab sends it back. Self-contained: no scripts, nothing loaded from anywhere. */
function page(res: http.ServerResponse, status: number, heading: string, text: string) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    connection: 'close',
  }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Tuska</title><body style="font:16px/1.5 system-ui,sans-serif;margin:3em auto;max-width:36em;padding:0 1em"><h1 style="font-size:1.4em">${escape(heading)}</h1><p>${escape(text)}</p></body></html>`)
}

async function onCallback(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) return page(res, 404, 'Not found', 'There is nothing here.')
  const state = url.searchParams.get('state') ?? ''
  const p = pending.get(state)
  // The state is a one-off secret that only the sign-in link carried, so a link made elsewhere cannot sign the app in.
  if (!p) return page(res, 400, 'This sign-in has expired', 'It was not started by Tuska, or has already finished or been replaced. Start signing in again from Tuska.')
  dropPending(state)
  const error = url.searchParams.get('error')
  const code = url.searchParams.get('code')
  if (error || !code) {
    const why = error === 'access_denied' ? 'You did not allow Tuska to read from GitLab.' : `GitLab said: ${(url.searchParams.get('error_description') || error || 'no sign-in code').slice(0, 300)}`
    lastError.set(p.base, why)
    return page(res, 400, `Not signed in to ${p.host}`, `${why} You can close this tab.`)
  }
  try {
    const tokens = await tokenRequest(p.base, { client_id: p.clientId, grant_type: 'authorization_code', code, code_verifier: p.verifier, redirect_uri: redirectUri() })
    tokens.verifier = p.verifier
    const user = await whoAmI(p.base, tokens.access).catch(() => undefined)
    writeTokens(p.base, tokens, user ?? '')
    page(res, 200, `Signed in to ${p.host}${user ? ` as @${user}` : ''}`, 'You can close this tab and go back to Tuska.')
  } catch (e: any) {
    const why = `Signing in failed: ${String(e?.message ?? e).slice(0, 300)}`
    lastError.set(p.base, why)
    page(res, 502, `Not signed in to ${p.host}`, why)
  }
}

async function tokenRequest(base: string, form: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'tuska' },
    body: new URLSearchParams(form).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => ({}))
  if (!res.ok || typeof body?.access_token !== 'string') {
    throw Object.assign(new Error(String(body?.error_description ?? body?.error ?? `GitLab answered ${res.status}`)), { status: res.status })
  }
  const lasts = Number(body.expires_in) > 0 ? Number(body.expires_in) : 7200
  return { access: body.access_token, refresh: typeof body.refresh_token === 'string' ? body.refresh_token : undefined, expiresAt: Date.now() + lasts * 1000 }
}

async function whoAmI(base: string, token: string): Promise<string | undefined> {
  const res = await fetch(`${base}/api/v4/user`, {
    headers: { accept: 'application/json', 'user-agent': 'tuska', authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => ({}))
  return res.ok && typeof body?.username === 'string' ? body.username : undefined
}

/** A usable access token for the GitLab at `base`, refreshed first if it is about to run out; undefined if not signed in there. */
export async function gitlabToken(base: string): Promise<string | undefined> {
  const t = readTokens(base)
  if (!t) return undefined
  if (t.expiresAt - Date.now() > REFRESH_EARLY_MS) return t.access
  return refresh(base, t.access)
}

/** GitLab turned `token` down: refreshes once. Resolves undefined if that does not work (the user is then signed out). */
export function gitlabTokenRejected(base: string, token: string): Promise<string | undefined> {
  return refresh(base, token)
}

function refresh(base: string, stale: string): Promise<string | undefined> {
  const running = refreshing.get(base)
  if (running) return running
  const p = (async () => {
    const t = readTokens(base)
    if (!t) return undefined
    // Refreshed by someone else in the meantime.
    if (t.access !== stale && t.expiresAt - Date.now() > REFRESH_EARLY_MS) return t.access
    const clientId = clientIdFor(base)
    if (!t.refresh || !clientId) return signedOut(base)
    let fresh: Tokens
    try {
      fresh = await tokenRequest(base, { client_id: clientId, grant_type: 'refresh_token', refresh_token: t.refresh, redirect_uri: redirectUri(), ...(t.verifier ? { code_verifier: t.verifier } : {}) })
    } catch (e: any) {
      // Turned down (revoked, or the application was removed): signed out. Anything else (no network): try again next time.
      if (e?.status === 400 || e?.status === 401) return signedOut(base)
      throw e
    }
    fresh.verifier = t.verifier
    writeTokens(base, fresh)
    return fresh.access
  })().finally(() => { if (refreshing.get(base) === p) refreshing.delete(base) })
  refreshing.set(base, p)
  return p
}

function signedOut(base: string): undefined {
  writeTokens(base, undefined)
  lastError.set(base, 'Your sign-in ran out or was withdrawn. Sign in again.')
  return undefined
}

/** Signs out of a GitLab: forgets its tokens here and asks GitLab to withdraw them. The Application ID is kept. */
export async function gitlabSignOut(req: unknown): Promise<void> {
  const r = gitlabRemote((req as Record<string, unknown> | undefined)?.base)
  if (!r) throw new Error('Not a GitLab address')
  const t = readTokens(r.base)
  const clientId = clientIdFor(r.base)
  if (load().hosts[r.base]) writeTokens(r.base, undefined)
  for (const [s, p] of pending) if (p.base === r.base) dropPending(s)
  lastError.delete(r.base)
  if (!t || !clientId) return
  await fetch(`${r.base}/oauth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'tuska' },
    body: new URLSearchParams({ client_id: clientId, token: t.access }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  }).catch(() => undefined) // forgotten here either way
}

/** Every GitLab Tuska has an Application ID or a sign-in for, and how each sign-in stands. */
export function gitlabAccounts(): GitLabAccounts {
  const hosts = load().hosts
  const bases = new Set([...Object.keys(hosts), ...[...pending.values()].map((p) => p.base), ...lastError.keys()])
  return {
    enabled: features.gitlab,
    redirectUri: redirectUri(),
    scope: GITLAB_SCOPE,
    builtIn: Object.keys(BUILT_IN_CLIENT_IDS),
    hosts: [...bases].sort().map((base) => {
      const own = hosts[base]?.clientId
      const user = hosts[base]?.user
      return {
        base,
        host: new URL(base).host,
        signedIn: !!readTokens(base),
        ...(user ? { user } : {}),
        ...(own ?? BUILT_IN_CLIENT_IDS[base] ? { clientId: own ?? BUILT_IN_CLIENT_IDS[base] } : {}),
        builtInClient: !own && !!BUILT_IN_CLIENT_IDS[base],
        waiting: [...pending.values()].some((p) => p.base === base),
        ...(lastError.has(base) ? { error: lastError.get(base) } : {}),
      }
    }),
  }
}
