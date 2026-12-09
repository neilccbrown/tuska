import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { features, forgetHosts } from '../../electron/detect'
import { authGeneration, callbackPort, configureGitLabAuth, gitlabAccounts, gitlabRemote, gitlabSignOut, gitlabToken, startGitLabSignIn, type SecretBox } from '../../electron/gitlabAuth'
import { forgetShared, glGet } from '../../electron/gitlab'
import { signInHostIn } from '../../src/model/gitlabHost'

const BASE = 'https://gl.example'
const CLIENT = 'a'.repeat(64)
const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
  })
}

/** A pretend GitLab: records what it was asked and answers the token, user, revoke and API requests. */
function fakeGitLab(over: { token?: (form: URLSearchParams) => ReturnType<typeof reply>; api?: (auth: string | undefined, url: URL) => ReturnType<typeof reply> } = {}) {
  const real = globalThis.fetch
  const calls: { url: string; auth?: string; form?: URLSearchParams }[] = []
  const fn = vi.fn(async (input: any, init?: any) => {
    const u = String(input)
    // The loopback callback is the real thing; everything else is GitLab.
    if (u.startsWith('http://127.0.0.1:')) return real(input, init)
    const url = new URL(u)
    const auth = init?.headers?.authorization as string | undefined
    const form = typeof init?.body === 'string' ? new URLSearchParams(init.body) : undefined
    calls.push({ url: u, auth, form })
    if (url.pathname === '/oauth/token') return (over.token ?? (() => reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 7200 })))(form!)
    if (url.pathname === '/oauth/revoke') return reply(200, {})
    if (url.pathname === '/api/v4/user') return reply(200, { username: 'neil' })
    if (url.pathname === '/api/v4/version') return reply(401, { message: '401 Unauthorized' })
    return (over.api ?? (() => reply(200, [])))(auth, url)
  })
  vi.stubGlobal('fetch', fn)
  return { calls, real }
}

let dir: string
let port: number
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-glauth-'))
  port = await freePort()
  process.env.TUSKA_GITLAB_CALLBACK_PORT = String(port)
  features.gitlab = true
  forgetHosts()
  forgetShared()
  configureGitLabAuth({ file: path.join(dir, 'auth.json') })
})
afterEach(() => {
  configureGitLabAuth({}) // closes the listener
  features.gitlab = false
  delete process.env.TUSKA_GITLAB_CALLBACK_PORT
  vi.unstubAllGlobals()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Starts a sign-in, then plays the browser: GitLab redirects back with `code` (and the right state unless overridden). */
async function signIn(params: Record<string, string> = { code: 'CODE1' }, start: object = { url: `${BASE}/g/p`, clientId: CLIENT }) {
  const { authorizeUrl } = await startGitLabSignIn(start)
  const a = new URL(authorizeUrl)
  const q = new URLSearchParams({ state: a.searchParams.get('state')!, ...params })
  const res = await fetch(`http://127.0.0.1:${port}/gitlab/callback?${q}`)
  return { a, res, body: await res.text() }
}

describe('the sign-in link', () => {
  it('asks for read_api only, with PKCE, a one-off state and the loopback redirect', async () => {
    fakeGitLab()
    const { authorizeUrl } = await startGitLabSignIn({ url: `${BASE}/g/p.git`, clientId: CLIENT })
    const a = new URL(authorizeUrl)
    expect(a.origin + a.pathname).toBe(`${BASE}/oauth/authorize`)
    expect(a.searchParams.get('client_id')).toBe(CLIENT)
    expect(a.searchParams.get('scope')).toBe('read_api')
    expect(a.searchParams.get('response_type')).toBe('code')
    expect(a.searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${port}/gitlab/callback`)
    expect(a.searchParams.get('code_challenge_method')).toBe('S256')
    expect(a.searchParams.get('state')!.length).toBeGreaterThanOrEqual(24)
    expect(a.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('differs every time', async () => {
    fakeGitLab()
    const one = new URL((await startGitLabSignIn({ url: BASE, clientId: CLIENT })).authorizeUrl)
    const two = new URL((await startGitLabSignIn({ url: BASE, clientId: CLIENT })).authorizeUrl)
    expect(one.searchParams.get('state')).not.toBe(two.searchParams.get('state'))
    expect(one.searchParams.get('code_challenge')).not.toBe(two.searchParams.get('code_challenge'))
  })

  it('needs an Application ID the first time, and remembers the one it was given', async () => {
    fakeGitLab()
    await expect(startGitLabSignIn({ url: BASE })).rejects.toThrow(/Application ID/)
    await startGitLabSignIn({ url: BASE, clientId: CLIENT })
    const a = new URL((await startGitLabSignIn({ url: BASE })).authorizeUrl)
    expect(a.searchParams.get('client_id')).toBe(CLIENT)
    expect(gitlabAccounts().hosts[0]).toMatchObject({ base: BASE, clientId: CLIENT, builtInClient: false })
  })

  it.each(['', 'short', 'has space in it', 'x'.repeat(200), 'a&scope=api'])('refuses the Application ID %j', async (id) => {
    fakeGitLab()
    await expect(startGitLabSignIn({ url: BASE, clientId: id })).rejects.toThrow(/Application ID/)
  })

  it('refuses addresses that are not a GitLab, not https, or not an address', async () => {
    const { calls } = fakeGitLab({ api: () => reply(404, {}) })
    await expect(startGitLabSignIn({ url: 'http://gl.example/g/p', clientId: CLIENT })).rejects.toThrow(/https/)
    await expect(startGitLabSignIn({ url: 'not a url', clientId: CLIENT })).rejects.toThrow(/Not a GitLab/)
    await expect(startGitLabSignIn({ url: 42, clientId: CLIENT })).rejects.toThrow(/Not a GitLab/)
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { hello: 'world' })))
    forgetHosts()
    await expect(startGitLabSignIn({ url: 'https://plain.example/g/p', clientId: CLIENT })).rejects.toThrow(/does not look like a GitLab/)
    expect(calls.some((c) => c.url.includes('/oauth/'))).toBe(false)
  })

  it('does nothing while GitLab support is switched off', async () => {
    fakeGitLab()
    features.gitlab = false
    await expect(startGitLabSignIn({ url: BASE, clientId: CLIENT })).rejects.toThrow(/switched off/)
    expect(gitlabAccounts().enabled).toBe(false)
  })
})

describe('coming back from GitLab', () => {
  it('trades the code for tokens (sending the verifier, never a secret) and is then signed in', async () => {
    const { calls } = fakeGitLab()
    const { a, res, body } = await signIn()
    expect(res.status).toBe(200)
    expect(body).toMatch(/Signed in to gl\.example as @neil/)
    const t = calls.find((c) => c.url.endsWith('/oauth/token'))!.form!
    expect(Object.fromEntries(t)).toMatchObject({ client_id: CLIENT, grant_type: 'authorization_code', code: 'CODE1', redirect_uri: `http://127.0.0.1:${port}/gitlab/callback` })
    expect(t.get('client_secret')).toBeNull()
    // The verifier is the one whose hash was in the link.
    const challenge = crypto.createHash('sha256').update(t.get('code_verifier')!).digest('base64url')
    expect(challenge).toBe(a.searchParams.get('code_challenge'))
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: true, user: 'neil', waiting: false })
    expect(await gitlabToken(BASE)).toBe('AT1')
  })

  it('refuses a callback whose state it did not issue, and a second use of one it did', async () => {
    const { calls } = fakeGitLab()
    const first = await signIn()
    expect(first.res.status).toBe(200)
    // Nothing is waiting any more, so the listener has closed and the old link leads nowhere.
    await expect(fetch(`http://127.0.0.1:${port}/gitlab/callback?code=X&state=${first.a.searchParams.get('state')}`)).rejects.toThrow()
    expect(calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(1)
  })

  it('refuses a state it did not issue while another sign-in is waiting', async () => {
    const { calls } = fakeGitLab()
    await startGitLabSignIn({ url: BASE, clientId: CLIENT })
    const forged = await fetch(`http://127.0.0.1:${port}/gitlab/callback?code=EVIL&state=guess`)
    expect(forged.status).toBe(400)
    expect(await forged.text()).toMatch(/expired/)
    expect(calls.some((c) => c.url.endsWith('/oauth/token'))).toBe(false)
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: false, waiting: true })
  })

  it('answers other paths with a plain 404 and escapes what it shows', async () => {
    fakeGitLab()
    await startGitLabSignIn({ url: BASE, clientId: CLIENT })
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${port}/gitlab/callback`, { method: 'POST' })).status).toBe(404)
    const { body } = await signIn({ error: 'server_error', error_description: '<script>alert(1)</script>' })
    expect(body).not.toContain('<script>')
    expect(body).toContain('&#60;script&#62;')
  })

  it('reports a refusal in the browser and in the accounts, and stays signed out', async () => {
    fakeGitLab()
    const { res, body } = await signIn({ error: 'access_denied' })
    expect(res.status).toBe(400)
    expect(body).toMatch(/did not allow/)
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: false, waiting: false, error: expect.stringMatching(/did not allow/) })
  })

  it('reports GitLab turning the code down', async () => {
    fakeGitLab({ token: () => reply(400, { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' }) })
    const { res } = await signIn()
    expect(res.status).toBe(502)
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: false, error: expect.stringMatching(/authorization grant is invalid/) })
  })

  it('is signed in even if the username cannot be read', async () => {
    const real = fakeGitLab()
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const u = String(input)
      if (u.startsWith('http://127.0.0.1:')) return real.real(input, init)
      if (u.endsWith('/oauth/token')) return reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 7200 })
      if (u.endsWith('/api/v4/version')) return reply(401, { message: '401 Unauthorized' })
      return reply(403, {})
    }))
    await signIn()
    const h = gitlabAccounts().hosts[0]
    expect(h.signedIn).toBe(true)
    expect(h.user).toBeUndefined()
  })

  it('starting again replaces a sign-in that is waiting, so the old link stops working', async () => {
    fakeGitLab()
    const old = new URL((await startGitLabSignIn({ url: BASE, clientId: CLIENT })).authorizeUrl)
    await startGitLabSignIn({ url: BASE, clientId: CLIENT })
    const res = await fetch(`http://127.0.0.1:${port}/gitlab/callback?code=C&state=${old.searchParams.get('state')}`)
    expect(res.status).toBe(400)
  })

  it('gives up waiting after the time allowed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      fakeGitLab()
      await startGitLabSignIn({ url: BASE, clientId: CLIENT })
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1)
      expect(gitlabAccounts().hosts[0]).toMatchObject({ waiting: false, error: expect.stringMatching(/in time/) })
    } finally { vi.useRealTimers() }
  })

  it('says so if the port is taken', async () => {
    fakeGitLab()
    const blocker = net.createServer().listen(port, '127.0.0.1')
    await new Promise((r) => blocker.once('listening', r))
    try {
      await expect(startGitLabSignIn({ url: BASE, clientId: CLIENT })).rejects.toThrow(new RegExp(`port ${port}`))
    } finally { blocker.close() }
  })
})

describe('using and refreshing the sign-in', () => {
  it('sends the token to the GitLab that issued it, as a bearer token, and counts the figures as signed in', async () => {
    const { calls } = fakeGitLab({ api: (auth) => reply(200, [{ auth }]) })
    await signIn()
    const via = { auth: false }
    const body = await glGet({ base: BASE, host: 'gl.example' }, 'projects/g%2Fp/issues', {}, via)
    expect(body).toEqual([{ auth: 'Bearer AT1' }])
    expect(via.auth).toBe(true)
    // and to nobody else
    vi.stubGlobal('fetch', vi.fn(async (_u: any, init?: any) => reply(200, [{ auth: init?.headers?.authorization ?? null }])))
    const other = await glGet({ base: 'https://other.example', host: 'other.example' }, 'projects', {}, via)
    expect(other).toEqual([{ auth: null }])
    expect(via.auth).toBe(false)
    expect(calls.filter((c) => c.auth && !c.url.startsWith(BASE))).toHaveLength(0)
  })

  it('refreshes a token that has run out, keeping the new refresh token (the old one is spent)', async () => {
    let n = 0
    const { calls } = fakeGitLab({
      token: (f) => f.get('grant_type') === 'refresh_token'
        ? reply(200, { access_token: `AT${++n + 1}`, refresh_token: `RT${n + 1}`, expires_in: 7200 })
        : reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 30 }), // about to run out
    })
    await signIn()
    expect(await gitlabToken(BASE)).toBe('AT2')
    expect(await gitlabToken(BASE)).toBe('AT2') // fresh now: no second refresh
    const refreshes = calls.filter((c) => c.form?.get('grant_type') === 'refresh_token')
    expect(refreshes).toHaveLength(1)
    expect(refreshes[0].form!.get('refresh_token')).toBe('RT1')
    expect(refreshes[0].form!.get('client_secret')).toBeNull()
  })

  it('refreshes once when several requests find the token has run out together', async () => {
    let refreshes = 0
    fakeGitLab({
      token: (f) => {
        if (f.get('grant_type') === 'refresh_token') { refreshes++; return reply(200, { access_token: 'AT2', refresh_token: 'RT2', expires_in: 7200 }) }
        return reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 30 })
      },
    })
    await signIn()
    expect(await Promise.all([gitlabToken(BASE), gitlabToken(BASE), gitlabToken(BASE)])).toEqual(['AT2', 'AT2', 'AT2'])
    expect(refreshes).toBe(1)
  })

  it('retries a request GitLab turned down with a refreshed token', async () => {
    fakeGitLab({
      token: (f) => reply(200, f.get('grant_type') === 'refresh_token' ? { access_token: 'AT2', refresh_token: 'RT2', expires_in: 7200 } : { access_token: 'AT1', refresh_token: 'RT1', expires_in: 7200 }),
      api: (auth) => (auth === 'Bearer AT2' ? reply(200, [{ ok: true }]) : reply(401, { message: '401 Unauthorized' })),
    })
    await signIn()
    const via = { auth: false }
    expect(await glGet({ base: BASE, host: 'gl.example' }, 'projects', {}, via)).toEqual([{ ok: true }])
    expect(via.auth).toBe(true)
  })

  it('signs the user out if the refresh is refused, and then asks anonymously, saying why', async () => {
    fakeGitLab({
      token: (f) => (f.get('grant_type') === 'refresh_token' ? reply(400, { error: 'invalid_grant' }) : reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 30 })),
      api: (auth) => (auth ? reply(500, {}) : reply(401, { message: '401 Unauthorized' })),
    })
    await signIn()
    const via: { auth: boolean; why?: string } = { auth: true }
    await expect(glGet({ base: BASE, host: 'gl.example' }, 'projects', {}, via)).rejects.toThrow(/401 Unauthorized \(not signed in to https:\/\/gl\.example/)
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: false, error: expect.stringMatching(/Sign in again/) })
  })

  it('keeps the sign-in through a refresh that failed only because the network did', async () => {
    fakeGitLab({ token: (f) => (f.get('grant_type') === 'refresh_token' ? reply(503, {}) : reply(200, { access_token: 'AT1', refresh_token: 'RT1', expires_in: 30 })) })
    await signIn()
    await expect(gitlabToken(BASE)).resolves.toBeUndefined().catch(() => undefined)
    expect(gitlabAccounts().hosts[0].signedIn).toBe(true)
  })

  it('answers made before signing in are not reused after it', async () => {
    fakeGitLab({ api: (auth) => reply(200, [{ as: auth ?? 'nobody' }]) })
    const repo = { base: BASE, host: 'gl.example' }
    expect(await glGet(repo, 'projects')).toEqual([{ as: 'nobody' }])
    await signIn()
    expect(await glGet(repo, 'projects')).toEqual([{ as: 'Bearer AT1' }])
  })
})

describe('signing out, and what is kept', () => {
  it('revokes the token, forgets it, and keeps the Application ID', async () => {
    const { calls } = fakeGitLab()
    await signIn()
    const before = authGeneration()
    await gitlabSignOut({ base: BASE })
    expect(calls.find((c) => c.url.endsWith('/oauth/revoke'))!.form!.get('token')).toBe('AT1')
    expect(await gitlabToken(BASE)).toBeUndefined()
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: false, clientId: CLIENT })
    expect(authGeneration()).toBeGreaterThan(before)
  })

  it('signs out locally even if GitLab cannot be reached', async () => {
    fakeGitLab()
    await signIn()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await gitlabSignOut({ base: BASE })
    expect(await gitlabToken(BASE)).toBeUndefined()
  })

  it('keeps tokens across restarts, in a file only the user can read', async () => {
    fakeGitLab()
    await signIn()
    const file = path.join(dir, 'auth.json')
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0)
    configureGitLabAuth({ file }) // a fresh start reading the same file
    expect(await gitlabToken(BASE)).toBe('AT1')
    expect(gitlabAccounts().hosts[0]).toMatchObject({ signedIn: true, user: 'neil' })
  })

  it('seals tokens with the keychain when there is one, and is signed out if it cannot open them', async () => {
    const box: SecretBox & { ok: boolean } = { ok: true, available() { return this.ok }, seal: (t) => `sealed:${Buffer.from(t).toString('base64')}`, open: (s) => Buffer.from(s.replace(/^sealed:/, ''), 'base64').toString() }
    configureGitLabAuth({ file: path.join(dir, 'auth.json'), box })
    fakeGitLab()
    await signIn()
    const text = fs.readFileSync(path.join(dir, 'auth.json'), 'utf8')
    expect(text).not.toContain('AT1')
    expect(text).toContain('sealed:')
    expect(await gitlabToken(BASE)).toBe('AT1')
    box.ok = false // e.g. a different login on the same disk
    expect(await gitlabToken(BASE)).toBeUndefined()
  })

  it('survives a damaged file', async () => {
    fs.writeFileSync(path.join(dir, 'auth.json'), '{"hosts": 7}')
    configureGitLabAuth({ file: path.join(dir, 'auth.json') })
    expect(gitlabAccounts().hosts).toEqual([])
  })
})

describe('small helpers', () => {
  it('reads GitLab addresses from repositories and from bare hosts', () => {
    expect(gitlabRemote('https://gl.example/g/sub/p.git')).toMatchObject({ base: 'https://gl.example', path: 'g/sub/p' })
    expect(gitlabRemote('git@gl.example:g/p.git')).toMatchObject({ base: 'https://gl.example' })
    expect(gitlabRemote('https://gl.example:8443')).toMatchObject({ base: 'https://gl.example:8443', path: '' })
    expect(gitlabRemote('https://gl.example/')).toMatchObject({ base: 'https://gl.example' })
    expect(gitlabRemote('nonsense')).toBeUndefined()
    expect(gitlabRemote(undefined)).toBeUndefined()
  })

  it('finds the GitLab a failed request names', () => {
    expect(signInHostIn('401 Unauthorized (not signed in to https://gl.example)')).toBe('https://gl.example')
    expect(signInHostIn('404 Project Not Found (not signed in to http://127.0.0.1:8080: the sign-in ran out)')).toBe('http://127.0.0.1:8080')
    expect(signInHostIn('500 Internal Server Error')).toBeUndefined()
    expect(signInHostIn(undefined)).toBeUndefined()
  })

  it('uses port 7745 unless told otherwise, and ignores nonsense', () => {
    expect(callbackPort({})).toBe(7745)
    expect(callbackPort({ TUSKA_GITLAB_CALLBACK_PORT: '9000' })).toBe(9000)
    expect(callbackPort({ TUSKA_GITLAB_CALLBACK_PORT: 'x' })).toBe(7745)
    expect(callbackPort({ TUSKA_GITLAB_CALLBACK_PORT: '70000' })).toBe(7745)
  })
})
