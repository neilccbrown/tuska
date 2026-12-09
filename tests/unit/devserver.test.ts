import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cloneRepo } from '../../electron/agent'
import { DevServerRunner, isListening, validateDevCommand, validateDevStart, type DevServerEvent } from '../../electron/devserver'
import { allocatePort, releasePort } from '../../electron/ports'
import { makeRepo, tmpDir } from './helpers'

const GUARD = path.resolve('electron/port-guard.cjs')
let origin: string, root: string, cwd: string
const ports: number[] = []
const runners: DevServerRunner[] = []

beforeAll(async () => {
  origin = makeRepo(); root = tmpDir('tuska-devserver-')
  cwd = await cloneRepo(root, 't1', `file://${origin}`)
  // A tiny "dev server": answers on $PORT (set by the runner), like a real one that honours the environment.
  fs.writeFileSync(path.join(cwd, 'serve.mjs'), `import http from 'node:http'
http.createServer((q, s) => s.end('port ' + process.env.PORT)).listen(Number(process.env.PORT), () => console.log('listening on ' + process.env.PORT))\n`)
})
afterEach(() => { runners.splice(0).forEach((r) => r.killAll()) })
afterAll(() => {
  ports.forEach(releasePort)
  fs.rmSync(origin, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true })
})

async function freePort() { const p = await allocatePort(); ports.push(p); return p }
function runner() {
  const events: { id: string; ev: DevServerEvent }[] = []
  const r = new DevServerRunner((id, ev) => events.push({ id, ev }), { portGuardPath: GUARD })
  runners.push(r)
  const next = (status: DevServerEvent['status'], ms?: number) => waitFor(() => events.find((e) => e.ev.status === status)?.ev, `a ${status} event`, ms)
  return { r, events, next }
}
async function waitFor<T>(f: () => T | undefined, what: string, ms = 10000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = f()
    if (v) return v
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}
/** Waits for nothing to be listening on `port` any more (the process takes a moment to die). */
async function closed(port: number) {
  for (let i = 0; i < 60 && (await isListening(port)); i++) await new Promise((res) => setTimeout(res, 50))
  expect(await isListening(port)).toBe(false)
}
const get = async (port: number) => (await fetch(`http://127.0.0.1:${port}/`)).text()

describe('DevServerRunner', () => {
  it('runs the command in the checkout on the task’s port, says when it is up, and stops it on request', async () => {
    const port = await freePort()
    const { r, next } = runner()
    r.start('t1', { cwd, port, command: 'node serve.mjs' })
    expect(r.runningIds()).toEqual(['t1'])
    const up = await next('running')
    expect(up.log.join('\n')).toContain(`listening on ${port}`)
    expect(await get(port)).toBe(`port ${port}`)
    expect(await isListening(port)).toBe(true)

    r.stop('t1')
    const stopped = await next('stopped')
    expect(stopped.log.join('\n')).toContain('listening')
    expect(r.runningIds()).toEqual([])
    await closed(port)
  })

  it('moves a script that hard-codes another port onto the task’s port (through the port guard)', async () => {
    const port = await freePort()
    const dir = path.join(cwd, 'node_modules', '.bin'); fs.mkdirSync(dir, { recursive: true })
    // A stand-in `vite`: reads --port like the real tool, and ignores PORT.
    fs.writeFileSync(path.join(dir, 'vite'), `#!/usr/bin/env node
const i = process.argv.indexOf('--port')
require('node:http').createServer((q, s) => s.end('vite on ' + process.argv[i + 1])).listen(Number(process.argv[i + 1]), '127.0.0.1')\n`, { mode: 0o755 })
    const { r, next } = runner()
    r.start('t1', { cwd, port, command: 'node node_modules/.bin/vite --port 8081' })
    await next('running')
    expect(await get(port)).toBe(`vite on ${port}`)
  })

  it('does not start a second server for a task that already has one', async () => {
    const port = await freePort()
    const { r, events, next } = runner()
    r.start('t1', { cwd, port, command: 'node serve.mjs' })
    r.start('t1', { cwd, port, command: 'node -e "process.exit(9)"' })
    await next('running')
    expect(events.filter((e) => e.ev.status === 'failed')).toEqual([])
    expect(r.runningIds()).toEqual(['t1'])
  })

  it('reports a command that fails, with the end of its output and its exit code', async () => {
    const port = await freePort()
    const { r, next } = runner()
    r.start('t1', { cwd, port, command: `node -e "console.log('about to fail'); console.error('boom'); process.exit(3)"` })
    const failed = await next('failed')
    expect(failed.code).toBe(3)
    expect(failed.log).toEqual(['about to fail', 'boom'])
    expect(r.runningIds()).toEqual([])
  })

  it('reports a command that cannot be found as failed', async () => {
    const { r, next } = runner()
    r.start('t1', { cwd, port: await freePort(), command: 'definitely-not-a-command-xyz' })
    expect((await next('failed')).log.join('\n')).toMatch(/not found|not recognized/i)
  })

  // npx alone can take many seconds to start on a busy Windows runner, hence the longer limits.
  it('stops everything the command started, not just the shell', { timeout: 60000 }, async () => {
    const port = await freePort()
    const { r, next } = runner()
    r.start('t1', { cwd, port, command: 'npx --no-install node serve.mjs || node serve.mjs' }) // a wrapper process, then the real server
    await next('running', 40000)
    r.killAll()
    await next('stopped')
    await closed(port)
  })

  it('can be started again after it ended', async () => {
    const port = await freePort()
    const { r, events, next } = runner()
    r.start('t1', { cwd, port, command: 'node -e "process.exit(0)"' })
    expect((await next('stopped')).code).toBe(0)
    r.start('t1', { cwd, port, command: 'node serve.mjs' })
    await waitFor(() => events.find((e) => e.ev.status === 'running'), 'running')
  })
})

describe('isListening', () => {
  it('sees a server on IPv4 and on IPv6, and nothing on a free port', async () => {
    const port = await freePort()
    expect(await isListening(port)).toBe(false)
    for (const host of ['127.0.0.1', '::1']) {
      const s = net.createServer().listen(port, host)
      await new Promise((r) => s.once('listening', r))
      expect(await isListening(port)).toBe(true)
      await new Promise((r) => s.close(r))
    }
  })
})

describe('validating a dev-server request from the renderer', () => {
  const base = () => ({ taskId: 't1', cwd, port: 5400, command: 'npm run dev' })
  it('accepts a command for a checkout we made, and trims it', () => {
    expect(validateDevStart(root, { ...base(), command: '  npm run dev ' })).toEqual({ taskId: 't1', cwd, port: 5400, command: 'npm run dev' })
  })
  it.each([[''], ['   '], ['a\nb'], ['a\rb'], ['a\0b'], ['x'.repeat(501)], [undefined], [42], [['npm']]])('rejects the command %j', (command) => {
    expect(() => validateDevCommand(command)).toThrow('Invalid dev-server command')
    expect(() => validateDevStart(root, { ...base(), command })).toThrow('Invalid dev-server command')
  })
  it.each([[80], [1023], [65536], [5400.5], ['5400'], [undefined], [null]])('rejects the port %j', (port) => {
    expect(() => validateDevStart(root, { ...base(), port })).toThrow('Invalid dev port')
  })
  it.each([['../x'], ['a/b'], [''], ['a b']])('rejects the task id %j', (taskId) => {
    expect(() => validateDevStart(root, { ...base(), taskId })).toThrow('Invalid task id')
  })
  it.each([['/etc'], ['/'], ['..'], ['nope'], [undefined]])('refuses to run outside our checkouts: %j', (dir) => {
    const cwd = dir === '..' || dir === 'nope' ? path.join(root, dir) : dir
    expect(() => validateDevStart(root, { ...base(), cwd })).toThrow('Checkout not found')
  })
})
