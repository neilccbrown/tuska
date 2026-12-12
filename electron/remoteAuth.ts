import crypto from 'node:crypto'
import fs from 'node:fs'
import { loadState, saveState } from './state'

/**
 * Remote mode (`TUSKA_REMOTE=1`, or `TUSKA_HOST` set): the browser backend may be reached from other machines, through a
 * reverse proxy that supplies TLS. Whoever gets in can run agents and commands as the user, so a password is required and
 * the backend refuses to start without one. A correct password is exchanged for a random session token, kept in an
 * HttpOnly, SameSite=Strict cookie; only a hash of the token is stored, so the file cannot be used to sign in.
 */
export const MIN_PASSWORD_LENGTH = 12
export const SESSION_COOKIE = 'tuska_session'
const SESSION_MS = 14 * 24 * 3600 * 1000
const MAX_SESSIONS = 50
const MAX_FAILURES = 10
const FAILURE_WINDOW_MS = 15 * 60 * 1000

export interface RemoteSettings {
  password: string
  /** Where Vite listens. Loopback by default, which is right when a reverse proxy on the same machine is in front. */
  host: string
}

/** Null in normal (local-only) use. Throws when remote mode is asked for without a usable password. */
export function remoteSettings(env: NodeJS.ProcessEnv = process.env): RemoteSettings | null {
  if (env.TUSKA_REMOTE !== '1' && !env.TUSKA_HOST) return null
  let password = env.TUSKA_PASSWORD
  if (password === undefined && env.TUSKA_PASSWORD_FILE) {
    try { password = fs.readFileSync(env.TUSKA_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '') } catch (e) { throw new Error(`Cannot read TUSKA_PASSWORD_FILE: ${(e as Error).message}`) }
  }
  if (!password) throw new Error('Remote mode needs a password: set TUSKA_PASSWORD or TUSKA_PASSWORD_FILE.')
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`The remote password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  // `all` (or `*`) means every network interface, as the address 0.0.0.0 does.
  const host = env.TUSKA_HOST === 'all' || env.TUSKA_HOST === '*' ? '0.0.0.0' : env.TUSKA_HOST || '127.0.0.1'
  return { password, host }
}

/** The value of one cookie in a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`
}
export const clearedSessionCookie = (secure: boolean) => `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`

/** Whether an Origin header names the same site as the Host header it arrived with (over http, or https behind the proxy). */
export function sameOrigin(origin: string, host: string): boolean {
  return origin === `http://${host}` || origin === `https://${host}`
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const scrypt = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) => crypto.scrypt(password, salt, 32, (e, k) => (e ? reject(e) : resolve(k))))

interface Stored { salt: string; key: string; sessions: Record<string, number> }

export type LoginResult = { ok: true; token: string } | { ok: false; retryAfterSec?: number }

export class RemoteAuth {
  private data!: Stored
  private failures: number[] = []
  /** Settles once the password's key is computed; sessions are only valid after it. */
  readonly ready: Promise<void>

  /** `file` keeps the salt, the password's key and the sessions. A changed password signs everyone out. */
  constructor(private readonly file: string, private readonly password: string, private readonly now: () => number = Date.now) {
    this.ready = this.load()
  }

  private async load() {
    let saved: Partial<Stored> = {}
    try { saved = JSON.parse(loadState(this.file) ?? '{}') } catch { /* start afresh */ }
    const salt = typeof saved.salt === 'string' && /^[0-9a-f]{32}$/.test(saved.salt) ? saved.salt : crypto.randomBytes(16).toString('hex')
    const key = (await scrypt(this.password, Buffer.from(salt, 'hex'))).toString('hex')
    const same = saved.salt === salt && saved.key === key && typeof saved.sessions === 'object' && saved.sessions !== null
    this.data = { salt, key, sessions: same ? { ...saved.sessions } : {} }
    this.prune()
    this.save()
  }

  private prune() {
    const t = this.now()
    const live = Object.entries(this.data.sessions).filter(([, exp]) => typeof exp === 'number' && exp > t).sort((a, b) => b[1] - a[1]).slice(0, MAX_SESSIONS)
    this.data.sessions = Object.fromEntries(live)
  }
  private save() { saveState(this.file, JSON.stringify(this.data)) }

  async login(candidate: unknown): Promise<LoginResult> {
    await this.ready
    const t = this.now()
    this.failures = this.failures.filter((f) => f > t - FAILURE_WINDOW_MS)
    // One counter for everyone: behind the proxy every request comes from the same address, so there is no one to blame.
    if (this.failures.length >= MAX_FAILURES) return { ok: false, retryAfterSec: Math.ceil((this.failures[0] + FAILURE_WINDOW_MS - t) / 1000) }
    const given = typeof candidate === 'string' && candidate.length <= 1024 ? await scrypt(candidate, Buffer.from(this.data.salt, 'hex')) : undefined
    if (!given || !crypto.timingSafeEqual(given, Buffer.from(this.data.key, 'hex'))) {
      this.failures.push(t)
      return { ok: false }
    }
    this.failures = []
    const token = crypto.randomBytes(32).toString('base64url')
    this.data.sessions[sha256(token)] = t + SESSION_MS
    this.prune()
    this.save()
    return { ok: true, token }
  }

  isValid(token: string | undefined): boolean {
    if (!token || !this.data) return false
    const exp = this.data.sessions[sha256(token)]
    return typeof exp === 'number' && exp > this.now()
  }

  logout(token: string | undefined) {
    if (!token || !this.data) return
    delete this.data.sessions[sha256(token)]
    this.save()
  }
}
