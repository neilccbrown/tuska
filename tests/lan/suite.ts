import { expect, request as pwRequest, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from '@playwright/test'
import net from 'node:net'
import { addProject, ask, chooseFreeText, clickNewTask, newTask, prompt, taskRow } from '../e2e/helpers'
import { PASSWORD, lanAddress } from './env'

/**
 * What remote mode (docs/LAN_RUNNING.md) must do, whichever way it is started: through `npm run dev`, `npm run dogfood`, or the
 * Electron app. Each caller starts its server in `start`, and says where it is.
 *
 * The server's login throttle is shared by everyone (behind a reverse proxy every request comes from one address), and it
 * allows ten wrong passwords in a row. So no group below makes more than nine, and each ends with a good sign-in, which resets it.
 * The throttle's own test makes ten and locks the server, so it runs last.
 */
export interface LanOptions {
  mode: 'dev' | 'dogfood' | 'electron'
  /** Where a browser on this machine reaches the app. */
  baseURL: string
  /** The port of the separate backend behind Vite, which must stay private. Absent for Electron, which has just the one. */
  backendPort?: number
  /** A repository the app can clone, for the test that does real work. */
  fixtureUrl: () => string
  start: () => Promise<void>
  stop?: () => Promise<void>
  /** The Electron app's own window. */
  hostPage?: () => Page
}

const API = { 'x-tuska': '1' }
const COOKIE = 'tuska_session'
type Json = Record<string, unknown>

/** Waits for the dependency install to end: a prompt sent during it has a note from the app added, which changes the (fake) agent's echo. */
const installed = (p: Page) => expect(p.getByTestId('installing')).toHaveCount(0, { timeout: 30_000 })
const port = (url: string) => Number(new URL(url).port)
const body = (r: APIResponse) => r.json().catch(() => ({})) as Promise<Json>
const tokenOf = (r: APIResponse) => /tuska_session=([^;]*)/.exec(r.headers()['set-cookie'] ?? '')?.[1]

/** A client with its own cookie jar, which sends the API's required header (and any others). */
const client = (baseURL: string, headers: Record<string, string> = {}) => pwRequest.newContext({ baseURL, extraHTTPHeaders: { ...API, ...headers } })
const login = (c: APIRequestContext, password: unknown = PASSWORD, headers: Record<string, string> = {}) =>
  c.post('/api/auth/login', { data: JSON.stringify({ password }), headers: { 'content-type': 'application/json', ...headers } })
/** A client holding a valid session, and its token. */
async function signedIn(baseURL: string) {
  const c = await client(baseURL)
  const r = await login(c)
  expect(r.status()).toBe(204)
  return { c, token: tokenOf(r)! }
}
/** A client that sends this session token by hand, as a script that kept it would. */
const withToken = (baseURL: string, token: string) => client(baseURL, { cookie: `${COOKIE}=${token}` })

async function waitUntilUp(baseURL: string) {
  const c = await client(baseURL)
  await expect.poll(async () => (await c.get('/api/auth/status').catch(() => undefined))?.status(), { timeout: 90_000, intervals: [250] }).toBe(200)
  await c.dispose()
}

/** Whether something is accepting connections at the address. */
const accepts = (host: string, p: number) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host, port: p })
  s.setTimeout(3000)
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
  s.once('timeout', () => { s.destroy(); resolve(false) })
})

export function registerLanSuite(o: LanOptions) {
  const lan = lanAddress()
  const url = o.baseURL
  const lanUrl = lan ? `http://${lan}:${port(url)}` : undefined

  test.use({ baseURL: url, channel: process.env.PW_CHANNEL === undefined ? 'chrome' : process.env.PW_CHANNEL || undefined })
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    await o.start()
    await waitUntilUp(url)
  })
  test.afterAll(async () => { await o.stop?.() })

  test.describe('without signing in', () => {
    test('the server says a password is required', async () => {
      const c = await client(url)
      const r = await c.get('/api/auth/status')
      expect(r.status()).toBe(200)
      expect(await body(r)).toEqual({ required: true, authenticated: false })
    })

    test('every API route refuses a request with no session, including ones that do not exist', async () => {
      const c = await client(url)
      const routes: [string, string, string?][] = [
        ['GET', '/api/info'], ['GET', '/api/state'], ['PUT', '/api/state', '{"evil":true}'], ['GET', '/api/events'],
        ['POST', '/api/clone', '{"taskId":"x","gitUrl":"https://example.com/a/b"}'], ['POST', '/api/send', '{}'],
        ['POST', '/api/open-terminal', '{"cwd":"/"}'], ['POST', '/api/runcommand/start', '{}'], ['POST', '/api/devserver/start', '{}'],
        ['POST', '/api/checkout-file-write', '{}'], ['POST', '/api/remove-checkout', '{}'], ['POST', '/api/approve', '{}'],
        ['POST', '/api/agent-sign-in'], ['POST', '/api/telemetry', '{}'], ['GET', '/api/gitlab/accounts'],
        ['GET', '/api/dogfood/status'], ['POST', '/api/dogfood/update'], ['POST', '/api/does-not-exist'],
      ]
      for (const [method, path, data] of routes) {
        const r = await c.fetch(path, { method, data, headers: data ? { 'content-type': 'application/json' } : {} })
        expect(r.status(), `${method} ${path}`).toBe(401)
        expect(await body(r), `${method} ${path}`).toEqual({ error: 'Sign in required', signIn: true })
      }
    })

    test('a refused request changes nothing', async () => {
      const { c } = await signedIn(url)
      expect((await c.put('/api/state', { data: JSON.stringify({ version: 1, projects: [], marker: 'mine' }) })).status()).toBe(204)
      const anon = await client(url)
      await anon.put('/api/state', { data: '{"marker":"evil"}' })
      const state = await (await c.get('/api/state')).text()
      expect(state).toContain('mine')
      expect(state).not.toContain('evil')
    })

    test('guessed, empty and malformed session cookies are refused', async () => {
      for (const cookie of [`${COOKIE}=`, `${COOKIE}=x`, `${COOKIE}=${'A'.repeat(43)}`, `${COOKIE}=../../etc/passwd`, `${COOKIE}=a; ${COOKIE}=b`, `other=${PASSWORD}`, 'garbage']) {
        const c = await client(url, { cookie })
        expect((await c.get('/api/info')).status(), cookie).toBe(401)
      }
    })

    test('the password is not accepted as a session, in a cookie, a header or the URL', async () => {
      for (const headers of [{ cookie: `${COOKIE}=${PASSWORD}` }, { authorization: `Bearer ${PASSWORD}` }, { authorization: `Basic ${Buffer.from(`a:${PASSWORD}`).toString('base64')}` }]) {
        const c = await client(url, headers)
        expect((await c.get(`/api/info?password=${encodeURIComponent(PASSWORD)}`)).status(), JSON.stringify(headers)).toBe(401)
      }
    })

    test('wrong passwords of every kind are refused with no session cookie', async () => {
      const c = await client(url)
      const wrong: unknown[] = ['wrong', '', ' ', PASSWORD + 'x', PASSWORD.toUpperCase(), 12345, null, ['a'], { password: PASSWORD }]
      for (const password of wrong) {
        const r = await login(c, password)
        expect(r.status(), JSON.stringify(password)).toBe(401)
        expect(await body(r)).toEqual({ error: 'Wrong password' })
        expect(r.headers()['set-cookie']).toBeUndefined()
      }
      expect((await c.get('/api/info')).status()).toBe(401) // and the client is still not signed in
      expect((await login(c)).status()).toBe(204) // a good sign-in resets the throttle
    })

    test('a malformed or missing login body is a wrong password, not a crash', async () => {
      const c = await client(url)
      for (const data of ['not json', '{}', '[]', 'null', '"x"', '{"password":']) {
        const r = await c.post('/api/auth/login', { data, headers: { 'content-type': 'application/json' } })
        expect(r.status(), data).toBe(401)
        expect(r.headers()['set-cookie']).toBeUndefined()
      }
      expect((await c.post('/api/auth/login')).status()).toBe(401) // no body at all
      expect((await login(c, 'x'.repeat(100_000))).status()).toBe(401) // an enormous guess is just wrong
      expect((await login(c)).status()).toBe(204)
    })

    test('a sign-in must come from the app\'s own page: a foreign Origin or no client header is refused even with the right password', async () => {
      const c = await client(url)
      for (const origin of ['https://evil.example', 'http://evil.example', 'null', url.replace('127.0.0.1', 'localhost.evil.example'), `${url}.evil.example`]) {
        const r = await login(c, PASSWORD, { origin })
        expect(r.status(), origin).toBe(403)
        expect(r.headers()['set-cookie']).toBeUndefined()
      }
      const bare = await pwRequest.newContext({ baseURL: url }) // no x-tuska header
      const r = await bare.post('/api/auth/login', { data: JSON.stringify({ password: PASSWORD }) })
      expect(r.status()).toBe(403)
      expect(r.headers()['set-cookie']).toBeUndefined()
      expect((await bare.get('/api/auth/status')).status()).toBe(403)
      // The page's own origin is fine.
      expect((await login(c, PASSWORD, { origin: url })).status()).toBe(204)
    })
  })

  test.describe('signing in', () => {
    test('the cookie cannot be read by scripts or sent by other sites', async () => {
      const c = await client(url)
      const r = await login(c)
      expect(r.status()).toBe(204)
      const cookie = r.headers()['set-cookie']
      expect(cookie).toMatch(/^tuska_session=[A-Za-z0-9_-]{40,};/)
      expect(cookie).toContain('HttpOnly')
      expect(cookie).toContain('SameSite=Strict')
      expect(cookie).toContain('Path=/')
      expect(cookie).toMatch(/Max-Age=\d{6,}/)
      expect(cookie).not.toContain('Secure') // plain HTTP here; a TLS proxy marks it Secure, below
    })

    test('behind a TLS proxy the cookie is marked Secure', async () => {
      const c = await client(url)
      const r = await login(c, PASSWORD, { 'x-forwarded-proto': 'https' })
      expect(r.status()).toBe(204)
      expect(r.headers()['set-cookie']).toContain('; Secure')
    })

    test('a signed-in client can use the API, and the session is its own', async () => {
      const { c } = await signedIn(url)
      expect(await body(await c.get('/api/auth/status'))).toEqual({ required: true, authenticated: true })
      const info = await c.get('/api/info')
      expect(info.status()).toBe(200)
      expect(await info.json()).toMatchObject({ version: expect.any(String) })
      const state = JSON.stringify({ version: 1, projects: [], note: 'written over the network' })
      expect((await c.put('/api/state', { data: state })).status()).toBe(204)
      expect(await (await c.get('/api/state')).text()).toBe(state)
      // Another client, which never signed in, gets nothing.
      const other = await client(url)
      expect((await other.get('/api/state')).status()).toBe(401)
    })

    test('each sign-in gets its own token, and signing out ends only that one', async () => {
      const a = await signedIn(url)
      const b = await signedIn(url)
      expect(a.token).not.toBe(b.token)
      expect((await a.c.post('/api/auth/logout')).status()).toBe(204)
      expect((await a.c.get('/api/info')).status()).toBe(401)
      expect((await b.c.get('/api/info')).status()).toBe(200)
    })

    test('a token that was signed out cannot be replayed', async () => {
      const { c, token } = await signedIn(url)
      const replay = await withToken(url, token)
      expect((await replay.get('/api/info')).status()).toBe(200) // it works by hand while it is alive
      await c.post('/api/auth/logout')
      expect((await replay.get('/api/info')).status()).toBe(401)
      expect((await replay.get('/api/state')).status()).toBe(401)
    })

    test('the event stream needs the session too, and works with it', async ({ page }) => {
      expect((await (await client(url)).get('/api/events')).status()).toBe(401)
      await signInInBrowser(page)
      const hello = await page.evaluate(() => new Promise<string>((resolve, reject) => {
        const es = new EventSource('/api/events')
        es.onmessage = (m) => { es.close(); resolve(m.data) }
        es.onerror = () => { es.close(); reject(new Error('event stream failed')) }
      }))
      expect(JSON.parse(hello)).toMatchObject({ kind: 'hello' })
    })
  })

  test.describe('where it listens', () => {
    test('the page answers on this machine\'s network address too, and signing in works there', async () => {
      test.skip(!lanUrl, 'this machine has no network address besides loopback')
      const c = await client(lanUrl!)
      expect(await body(await c.get('/api/auth/status'))).toEqual({ required: true, authenticated: false })
      expect((await c.get('/api/info')).status()).toBe(401)
      expect((await login(c, 'wrong')).status()).toBe(401)
      expect((await login(c, PASSWORD, { origin: lanUrl! })).status()).toBe(204)
      expect((await c.get('/api/info')).status()).toBe(200)
      // A page of this origin must be reached by this name: an Origin for another name does not match the Host.
      const mismatched = await client(lanUrl!)
      expect((await login(mismatched, PASSWORD, { origin: url })).status()).toBe(403)
    })

    test('the backend behind Vite is not on the network', async () => {
      test.skip(!lan || o.backendPort === undefined, 'needs a network address and a separate backend')
      expect(await accepts('127.0.0.1', o.backendPort!)).toBe(true)
      expect(await accepts(lan!, o.backendPort!)).toBe(false)
    })
  })

  test.describe('in the browser', () => {
    test('the page asks for the password instead of showing the app', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByRole('heading', { name: 'Tuska' })).toBeVisible()
      await expect(page.getByLabel('Password')).toBeVisible()
      await expect(page.getByRole('button', { name: '+ Add project' })).toHaveCount(0)
      await expect(page.getByText('Free text prompt')).toHaveCount(0)
    })

    test('a wrong password says so and stays on the form', async ({ page }) => {
      await page.goto('/')
      await page.getByLabel('Password').fill('not the password')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('alert')).toHaveText('That password is not right.')
      await expect(page.getByLabel('Password')).toHaveValue('')
      await expect(page.getByRole('button', { name: '+ Add project' })).toHaveCount(0)
      expect(await page.context().cookies()).toEqual([])
      await page.reload()
      await expect(page.getByLabel('Password')).toBeVisible()
      // Enter submits the form, and the right password gets in.
      await page.getByLabel('Password').fill(PASSWORD)
      await page.getByLabel('Password').press('Enter')
      await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
    })

    test('the right password opens the app, and it stays signed in across reloads but not once the cookie is gone', async ({ page, context }) => {
      await signInInBrowser(page)
      expect(await page.evaluate(() => document.cookie)).not.toContain(COOKIE) // HttpOnly: scripts cannot see it
      const cookies = await context.cookies()
      expect(cookies.find((c) => c.name === COOKIE)).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' })
      await page.reload()
      await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
      await context.clearCookies()
      await page.reload()
      await expect(page.getByLabel('Password')).toBeVisible()
    })

    test('a whole session over the network: add a project, start a task, and the agent answers', async ({ page }) => {
      const { c } = await signedIn(url)
      await c.put('/api/state', { data: JSON.stringify({ version: 1, projects: [] }) })
      await signInInBrowser(page)
      await addProject(page, o.fixtureUrl())
      await newTask(page)
      await installed(page)
      await ask(page, 'hello over the network')
      await expect(page.locator('.item.assistant')).toContainText('hello over the network')
      // The work is saved on the host, so a second browser that signs in sees the same project.
      const second = await signedIn(url)
      expect(await (await second.c.get('/api/state')).text()).toContain('"projects"')
      await page.reload()
      await expect(page.locator('.project').first()).toBeVisible()
    })

    test('the same works by the network address', async ({ page }) => {
      test.skip(!lanUrl, 'this machine has no network address besides loopback')
      await page.goto(lanUrl!)
      await expect(page.getByLabel('Password')).toBeVisible()
      await page.getByLabel('Password').fill('wrong')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('alert')).toBeVisible()
      await page.getByLabel('Password').fill(PASSWORD)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
      await expect(page.locator('.project').first()).toBeVisible() // the project the last test added
    })
  })

  test.describe('dogfood restarts', () => {
    test.skip(o.mode !== 'dogfood', 'only `npm run dogfood` can restart itself')

    test('updating the app from the network needs a session', async () => {
      const anon = await client(url)
      expect((await anon.get('/api/dogfood/status')).status()).toBe(401)
      expect((await anon.post('/api/dogfood/update')).status()).toBe(401)
    })

    test('a signed-in session survives the restart', async () => {
      const { c, token } = await signedIn(url)
      expect((await c.get('/api/dogfood/status')).status()).toBe(200)
      const update = await c.post('/api/dogfood/update')
      expect(update.status()).toBe(200)
      // The supervisor stops the whole stack and starts it again: wait to see it go away, then come back.
      const probe = await client(url)
      let wentDown = false
      await expect.poll(async () => {
        const r = await probe.get('/api/auth/status').catch(() => undefined)
        if (!r || r.status() !== 200) wentDown = true
        return wentDown && r?.status() === 200
      }, { timeout: 120_000, intervals: [100] }).toBe(true)
      const again = await withToken(url, token)
      expect((await again.get('/api/info')).status()).toBe(200)
      expect(await body(await probe.get('/api/auth/status'))).toEqual({ required: true, authenticated: false }) // and others still must sign in
    })
  })

  test.describe('several clients at once', () => {
    let opened: BrowserContext[] = []
    /** Another browser, with its own cookies: a different person's machine. */
    async function visit(browser: Browser) {
      const context = await browser.newContext({ baseURL: url })
      opened.push(context)
      const page = await context.newPage()
      await signInInBrowser(page)
      return page
    }
    test.beforeEach(async () => {
      const { c } = await signedIn(url)
      await c.put('/api/state', { data: JSON.stringify({ version: 1, projects: [] }) })
    })
    test.afterEach(async () => {
      for (const c of opened) await c.close()
      opened = []
    })

    const replies = (page: Page, text: string) => page.locator('.item.assistant', { hasText: `You said: ${text}` })
    const prompts = (page: Page) => page.locator('.item.user')
    /** A project and a task made on `a`, shown and selected on `b`. */
    async function sharedTask(a: Page, b: Page) {
      await addProject(a, o.fixtureUrl())
      await newTask(a)
      await chooseFreeText(a)
      await expect(a.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled({ timeout: 30_000 }) // cloned
      await taskRow(b, 'Task 1').click()
      await prompt(a).fill('')
      await installed(a)
      await installed(b)
    }
    async function bothShow(pages: Page[], text: string, count = 1) {
      for (const p of pages) {
        await expect(replies(p, text)).toHaveCount(1, { timeout: 20_000 })
        await expect(prompts(p)).toHaveCount(count)
      }
    }

    test('what one adds appears on the other without reloading', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await addProject(a, o.fixtureUrl())
      await expect(b.locator('.project')).toHaveCount(1)
      await newTask(b)
      await expect(taskRow(a, 'Task 1')).toBeVisible()
    })

    test('a prompt from either shows on both, with one reply', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await sharedTask(a, b)
      await ask(b, 'from the second')
      await bothShow([a, b], 'from the second')
      await ask(a, 'from the first')
      await bothShow([a, b], 'from the first', 2)
      // And it is what was saved, not just what these two pages hold.
      const c = await visit(browser)
      await taskRow(c, 'Task 1').click()
      await bothShow([c], 'from the first', 2)
      await expect(replies(c, 'from the second')).toHaveCount(1)
    })

    test('a client that joins while an agent is working does not interrupt it, and sees it finish', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await sharedTask(a, b)
      await ask(a, 'glacial work', false)
      await expect(prompts(b)).toHaveCount(1)
      const late = await visit(browser)
      await taskRow(late, 'Task 1').click()
      await expect(late.getByRole('button', { name: 'Interrupt' })).toBeVisible()
      await bothShow([a, b, late], 'glacial work')
      for (const p of [a, b, late]) await expect(p.getByText(/Interrupted: the app was closed/)).toHaveCount(0)
    })

    test('a question the agent asks can be answered from the other client', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await sharedTask(a, b)
      await ask(a, 'approval please', false)
      await expect(b.getByRole('button', { name: 'Allow once' })).toBeVisible({ timeout: 20_000 })
      await b.getByRole('button', { name: 'Allow once' }).click()
      await bothShow([a, b], 'approval please')
      await expect(a.getByRole('button', { name: 'Allow once' })).toHaveCount(0)
    })

    test('a prompt queued on one client is sent when the agent is free, once', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await sharedTask(a, b)
      await ask(a, 'glacial first', false)
      await expect(b.getByRole('button', { name: 'Interrupt' })).toBeVisible()
      await prompt(b).fill('queued second')
      await prompt(b).press('Enter')
      await expect(a.getByTestId('queued-message')).toHaveCount(1)
      await bothShow([a, b], 'queued second', 2)
      await expect(a.getByTestId('queued-message')).toHaveCount(0)
    })

    test('when the first client leaves, even mid-run, another carries on', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await sharedTask(a, b)
      await ask(b, 'glacial while leaving', false)
      await expect(prompts(a)).toHaveCount(1)
      await a.context().close()
      await bothShow([b], 'glacial while leaving')
      await ask(b, 'after the first left')
      await bothShow([b], 'after the first left', 2)
    })

    test('changes made at the same moment are all kept', async ({ browser }) => {
      const a = await visit(browser), b = await visit(browser)
      await addProject(a, o.fixtureUrl())
      await expect(b.locator('.project')).toHaveCount(1)
      await Promise.all([clickNewTask(a), clickNewTask(b)])
      for (const p of [a, b]) await expect(p.locator('.task')).toHaveCount(2)
      const c = await visit(browser)
      await expect(c.locator('.task')).toHaveCount(2)
    })

    test('the app\'s own window and a browser see each other\'s work', async ({ browser }) => {
      test.skip(!o.hostPage, 'only the Electron app has a window of its own')
      const host = o.hostPage!(), web = await visit(browser)
      await sharedTask(web, host)
      await ask(host, 'typed in the window')
      await bothShow([host, web], 'typed in the window')
      await ask(web, 'typed in the browser')
      await bothShow([host, web], 'typed in the browser', 2)
    })
  })

  // Last: it locks the server out for a quarter of an hour.
  test.describe('guessing', () => {
    test('after ten wrong passwords nobody can sign in for a while, but signed-in sessions are not disturbed', async ({ page }) => {
      const { c } = await signedIn(url) // also resets the count
      const guesser = await client(url)
      for (let i = 0; i < 10; i++) expect((await login(guesser, `guess ${i}`)).status(), `guess ${i}`).toBe(401)
      for (const password of ['one more', PASSWORD]) {
        const r = await login(guesser, password)
        expect(r.status(), password).toBe(429)
        expect(Number(r.headers()['retry-after'])).toBeGreaterThan(0)
        expect(await body(r)).toMatchObject({ error: 'Too many attempts', retryAfterSec: expect.any(Number) })
        expect(r.headers()['set-cookie']).toBeUndefined()
      }
      expect((await c.get('/api/info')).status()).toBe(200)
      // The form says so, rather than "wrong password".
      await page.goto('/')
      await page.getByLabel('Password').fill(PASSWORD)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await expect(page.getByRole('alert')).toContainText('Too many wrong passwords')
    })
  })
}

async function signInInBrowser(page: Page) {
  await page.goto('/')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: '+ Add project' })).toBeVisible()
}
