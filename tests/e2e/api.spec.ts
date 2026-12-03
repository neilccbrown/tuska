import { expect, test } from '@playwright/test'
import { SERVER_PORT } from './env'
import { API } from './helpers'

// The dev backend can clone repos and run an agent, so it must refuse requests that did not come from the app.
test.describe('dev backend security', () => {
  test('rejects requests without the app header', async ({ request }) => {
    const res = await request.get('/api/info')
    expect(res.status()).toBe(403)
  })

  test('accepts requests from the app', async ({ request }) => {
    const res = await request.get('/api/info', { headers: API })
    expect(res.ok()).toBe(true)
    expect((await res.json()).details).toContain('dev server')
  })

  test('rejects a foreign Origin', async ({ request }) => {
    const res = await request.get('/api/info', { headers: { ...API, origin: 'http://evil.example' } })
    expect(res.status()).toBe(403)
    expect((await res.json()).error).toBe('Bad Origin')
  })

  test('rejects an unexpected Host header (DNS rebinding)', async ({ request }) => {
    const res = await request.get(`http://127.0.0.1:${SERVER_PORT}/api/info`, { headers: { ...API, host: `evil.example:${SERVER_PORT}` } })
    expect(res.status()).toBe(403)
    expect((await res.json()).error).toBe('Bad Host header')
  })

  test('refuses to run an agent outside a checkout', async ({ request }) => {
    const res = await request.post('/api/send', {
      headers: API,
      data: { taskId: 'a', cwd: '/etc', sessionId: '123e4567-e89b-42d3-a456-426614174000', resume: false, prompt: 'hi' },
    })
    expect(res.status()).toBe(400)
    expect((await res.json()).error).toBe('Checkout not found')
  })

  test('refuses to inspect a directory outside the checkouts folder', async ({ request }) => {
    const res = await request.post('/api/repo-state', { headers: API, data: { cwd: '/tmp' } })
    expect(res.status()).toBe(400)
  })

  test('refuses a dangerous clone URL', async ({ request }) => {
    const res = await request.post('/api/clone', { headers: API, data: { taskId: 'x', gitUrl: '--upload-pack=evil' } })
    expect(res.status()).toBe(400)
    expect((await res.json()).error).toContain('Invalid Git URL')
  })

  test('unknown routes are 404', async ({ request }) => {
    expect((await request.get('/api/nope', { headers: API })).status()).toBe(404)
  })

  test('state round-trips through the API', async ({ request }) => {
    const body = JSON.stringify({ version: 1, projects: [], marker: 'round-trip' })
    expect((await request.put('/api/state', { headers: API, data: body })).status()).toBe(204)
    expect(await (await request.get('/api/state', { headers: API })).text()).toBe(body)
    await request.put('/api/state', { headers: API, data: JSON.stringify({ version: 1, projects: [] }) })
  })
})
