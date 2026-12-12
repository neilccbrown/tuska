import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RemoteAuth, readCookie, remoteSettings, sameOrigin, sessionCookie } from '../../electron/remoteAuth'
import { tmpDir } from './helpers'

const PW = 'correct horse battery'
const file = () => path.join(tmpDir(), 'remote-auth.json')

describe('remoteSettings', () => {
  it('is off unless remote mode is asked for', () => { expect(remoteSettings({})).toBeNull() })
  it('refuses remote mode without a password, or with a short one', () => {
    expect(() => remoteSettings({ TUSKA_REMOTE: '1' })).toThrow(/needs a password/)
    expect(() => remoteSettings({ TUSKA_REMOTE: '1', TUSKA_PASSWORD: 'short' })).toThrow(/at least/)
    expect(() => remoteSettings({ TUSKA_HOST: '0.0.0.0' })).toThrow(/needs a password/)
  })
  it('reads the password from the environment or a file, and listens on loopback unless told otherwise', () => {
    expect(remoteSettings({ TUSKA_REMOTE: '1', TUSKA_PASSWORD: PW })).toEqual({ password: PW, host: '127.0.0.1' })
    const f = path.join(tmpDir(), 'pw'); fs.writeFileSync(f, PW + '\n')
    expect(remoteSettings({ TUSKA_HOST: '0.0.0.0', TUSKA_PASSWORD_FILE: f })).toEqual({ password: PW, host: '0.0.0.0' })
    expect(remoteSettings({ TUSKA_HOST: 'all', TUSKA_PASSWORD: PW })?.host).toBe('0.0.0.0')
    expect(remoteSettings({ TUSKA_HOST: '192.168.1.5', TUSKA_PASSWORD: PW })?.host).toBe('192.168.1.5')
    expect(() => remoteSettings({ TUSKA_REMOTE: '1', TUSKA_PASSWORD_FILE: '/nonexistent/pw' })).toThrow(/TUSKA_PASSWORD_FILE/)
  })
})

describe('RemoteAuth', () => {
  it('signs in with the right password only, and the token then works until logout', async () => {
    const a = new RemoteAuth(file(), PW); await a.ready
    expect(await a.login('wrong')).toEqual({ ok: false })
    expect(await a.login(undefined)).toEqual({ ok: false })
    const r = await a.login(PW)
    if (!r.ok) throw new Error('should sign in')
    expect(a.isValid(r.token)).toBe(true)
    expect(a.isValid('nope')).toBe(false)
    expect(a.isValid(undefined)).toBe(false)
    a.logout(r.token)
    expect(a.isValid(r.token)).toBe(false)
  })
  it('keeps only a hash of the token, in a private file, and keeps sessions across a restart', async () => {
    const f = file()
    const a = new RemoteAuth(f, PW); await a.ready
    const r = await a.login(PW)
    if (!r.ok) throw new Error('should sign in')
    const text = fs.readFileSync(f, 'utf8')
    expect(text).not.toContain(r.token)
    expect(text).not.toContain(PW)
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o600)
    const b = new RemoteAuth(f, PW); await b.ready
    expect(b.isValid(r.token)).toBe(true)
  })
  it('signs everyone out when the password changes', async () => {
    const f = file()
    const a = new RemoteAuth(f, PW); await a.ready
    const r = await a.login(PW)
    if (!r.ok) throw new Error('should sign in')
    const b = new RemoteAuth(f, 'another long password'); await b.ready
    expect(b.isValid(r.token)).toBe(false)
    expect((await b.login(PW)).ok).toBe(false)
  })
  it('expires sessions', async () => {
    let now = 1_000_000
    const a = new RemoteAuth(file(), PW, () => now); await a.ready
    const r = await a.login(PW)
    if (!r.ok) throw new Error('should sign in')
    now += 15 * 24 * 3600 * 1000
    expect(a.isValid(r.token)).toBe(false)
  })
  it('stops listening after too many wrong passwords, then allows another go', async () => {
    let now = 1_000_000
    const a = new RemoteAuth(file(), PW, () => now); await a.ready
    for (let i = 0; i < 10; i++) expect(await a.login('wrong')).toEqual({ ok: false })
    const locked = await a.login(PW)
    expect(locked).toMatchObject({ ok: false, retryAfterSec: expect.any(Number) })
    now += 16 * 60 * 1000
    expect((await a.login(PW)).ok).toBe(true)
  })
})

describe('request helpers', () => {
  it('reads one cookie out of a header', () => {
    expect(readCookie('a=1; tuska_session=abc; b=2', 'tuska_session')).toBe('abc')
    expect(readCookie('xtuska_session=abc', 'tuska_session')).toBeUndefined()
    expect(readCookie(undefined, 'a')).toBeUndefined()
  })
  it('makes a cookie scripts cannot read and other sites cannot send, Secure when behind TLS', () => {
    expect(sessionCookie('t', false)).toMatch(/HttpOnly; SameSite=Strict; Path=\//)
    expect(sessionCookie('t', false)).not.toContain('Secure')
    expect(sessionCookie('t', true)).toContain('; Secure')
  })
  it('accepts an Origin only if it is the page the request is for', () => {
    expect(sameOrigin('https://pi.local', 'pi.local')).toBe(true)
    expect(sameOrigin('http://192.168.1.5:5611', '192.168.1.5:5611')).toBe(true)
    expect(sameOrigin('https://evil.example', 'pi.local')).toBe(false)
    expect(sameOrigin('https://pi.local.evil.example', 'pi.local')).toBe(false)
  })
})
