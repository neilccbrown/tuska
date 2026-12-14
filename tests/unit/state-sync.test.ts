import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyOps, diff, withOps, type Op } from '../../electron/stateOps'
import { StateHub, type Participant } from '../../electron/stateHub'
import { SyncClient, type SyncMessage } from '../../src/platform/sync'
import { tmpDir } from './helpers'

const msg = (k: string, text = k) => ({ _k: k, text })
const doc = (messages = [msg('a')]) => ({ version: 1, projects: [{ id: 'p', tasks: [{ id: 't', status: 'idle', messages }] }] })

describe('diff and applyOps', () => {
  const roundTrip = (from: unknown, to: unknown) => { const copy = structuredClone(from) as object; applyOps(copy, diff(from, to)); expect(copy).toEqual(to) }
  it('turns one state into another: additions, removals, changes and reordering', () => {
    const before = doc([msg('a'), msg('b'), msg('c')])
    roundTrip(before, doc([msg('c'), msg('a', 'edited'), msg('d')]))
    roundTrip(before, { version: 1, projects: [] })
    roundTrip({ version: 1, projects: [] }, before)
    roundTrip({ a: [1, 2], b: 'x', c: { d: 1 } }, { a: [2], c: { e: 2 } })
    expect(diff(before, structuredClone(before))).toEqual([])
    expect(diff({ a: 1 }, { a: 1, b: undefined })).toEqual([])
  })
  it('sends only what changed', () => {
    const before = doc([msg('a'), msg('b')])
    const after = structuredClone(before); after.projects[0].tasks[0].status = 'running'
    expect(diff(before, after)).toEqual([{ p: ['projects', { k: 'p' }, 'tasks', { k: 't' }, 'status'], set: 'running' }])
  })
  it('merges two clients\' changes to different things', () => {
    const base = doc()
    const one = structuredClone(base); one.projects[0].tasks[0].messages.push(msg('one'))
    const two = structuredClone(base); two.projects[0].tasks[0].messages.push(msg('two')); two.projects[0].tasks[0].status = 'done'
    const server = structuredClone(base)
    applyOps(server, diff(base, one)); applyOps(server, diff(base, two))
    expect(server.projects[0].tasks[0].messages.map((m) => m._k)).toEqual(['a', 'two', 'one'])
    expect(server.projects[0].tasks[0].status).toBe('done')
  })
  it('drops a change to something another client removed, and never reaches a prototype', () => {
    const state = { version: 1, projects: [] as unknown[] }
    applyOps(state, [{ p: ['projects', { k: 'gone' }, 'name'], set: 'x' }, { p: ['__proto__', 'polluted'], set: true }, { p: ['constructor', 'prototype', 'polluted'], set: true }])
    expect(state).toEqual({ version: 1, projects: [] })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('withOps', () => {
  it('gives what applyOps gives, leaving the original and its parts as they were', () => {
    const before = doc([msg('a'), msg('b')])
    before.projects.push({ id: 'other', tasks: [] })
    const after = structuredClone(before)
    after.projects[0].tasks[0].messages = [msg('b'), msg('a', 'edited'), msg('c')]
    after.projects[0].tasks[0].status = 'done'
    const original = structuredClone(before)
    const result = withOps(before, diff(before, after))
    expect(result).toEqual(after)
    expect(before).toEqual(original)
    expect(result.projects[1]).toBe(before.projects[1]) // what did not change is not copied
  })
  it('copies along the path of a removed field, and drops changes to what is not there', () => {
    const before = { a: { b: { c: 1, d: 2 } } }
    const ops: Op[] = [{ p: ['a', 'b', 'c'], del: true }, { p: ['gone', 'x'], set: 1 }, { p: ['__proto__', 'polluted'], set: true }]
    expect(withOps(before, ops)).toEqual({ a: { b: { d: 2 } } })
    expect(before).toEqual({ a: { b: { c: 1, d: 2 } } })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

const member = (preferred = false) => {
  const got: { kind: string; leader?: boolean }[] = []
  return { got, preferred, send: (m: object) => got.push(m as never) } satisfies Participant & { got: unknown[] }
}

describe('StateHub leadership', () => {
  const hub = () => new StateHub(path.join(tmpDir(), 'state.json'))
  it('makes the first client the leader, and hands over when it leaves', () => {
    const h = hub(), a = member(), b = member()
    expect(h.join('a', a)).toEqual({ leader: true, peers: 0 })
    expect(h.join('b', b)).toEqual({ leader: false, peers: 1 })
    h.leave('a', a)
    expect(b.got).toEqual([{ kind: 'role', leader: true }])
  })
  it('gives the lead to the app\'s own window whenever it is there', () => {
    const h = hub(), web = member(), win = member(true)
    h.join('web', web)
    expect(h.join('win', win).leader).toBe(true)
    expect(web.got).toEqual([{ kind: 'role', leader: false }])
    h.leave('win', win)
    expect(web.got.at(-1)).toEqual({ kind: 'role', leader: true })
  })
  it('ignores the late close of a connection that has been replaced', () => {
    const h = hub(), old = member(), fresh = member(), other = member()
    h.join('a', old); h.join('b', other); h.join('a', fresh)
    h.leave('a', old)
    expect(h.join('c', member()).peers).toBe(2)
  })
})

/** Two clients of one hub, with the hub's messages delivered as they would be over the network. */
function pair(start = doc()) {
  const hub = new StateHub(path.join(tmpDir(), 'state.json'))
  hub.replace(JSON.stringify(start))
  const pending: Promise<void>[] = []
  const make = (id: string) => {
    const live = { state: structuredClone(start) }
    const client = new SyncClient({ load: async () => hub.load(id), send: async (base, ops, sel) => hub.apply(id, base, structuredClone(ops), sel) })
    client.connect(() => structuredClone(live.state), (ops) => applyOps(live.state, ops))
    let online = true
    hub.join(id, { send: (m) => { if (online && (m as SyncMessage).kind !== ('role' as string)) pending.push(client.receive(structuredClone(m) as SyncMessage)) } })
    return { client, live, task: () => live.state.projects[0].tasks[0], offline: (v: boolean) => { online = !v } }
  }
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)) }
  return { hub, a: make('client-a'), b: make('client-b'), settle }
}

describe('SyncClient', () => {
  it('shows one client what the other does', async () => {
    const { a, b, settle } = pair()
    await a.client.load(); await b.client.load()
    a.task().messages.push(msg('new')); a.task().status = 'running'
    await a.client.save(''); await settle()
    expect(b.live.state).toEqual(a.live.state)
  })
  it('converges when both change things at once', async () => {
    const { a, b, settle, hub } = pair()
    await a.client.load(); await b.client.load()
    a.task().messages.push(msg('from-a'))
    b.task().messages.push(msg('from-b'))
    await Promise.all([a.client.save(''), b.client.save('')]); await settle()
    const server = JSON.parse(hub.load().text!)
    expect(server.projects[0].tasks[0].messages.map((m: { _k: string }) => m._k).sort()).toEqual(['a', 'from-a', 'from-b'])
    expect(a.live.state.projects).toEqual(server.projects)
    expect(b.live.state.projects).toEqual(server.projects)
  })
  it('keeps unsent local changes when it takes on others\'', async () => {
    const { a, b, settle } = pair()
    await a.client.load(); await b.client.load()
    b.task().messages.push(msg('unsent'))
    a.task().status = 'done'
    await a.client.save(''); await settle()
    expect(b.task().status).toBe('done')
    await b.client.save(''); await settle()
    expect(a.task().messages.map((m) => m._k)).toEqual(['a', 'unsent'])
  })
  it('catches up after missing messages, and after the state is replaced', async () => {
    const { a, b, settle, hub } = pair()
    await a.client.load(); await b.client.load()
    b.offline(true)
    a.task().status = 'running'; await a.client.save(''); await settle()
    expect(b.task().status).toBe('idle')
    b.offline(false)
    await b.client.resync()
    expect(b.task().status).toBe('running')
    hub.replace(JSON.stringify({ version: 1, projects: [] })); await settle()
    expect(a.live.state.projects).toEqual([])
    expect(b.live.state.projects).toEqual([])
  })
  it('keeps each client\'s selection to itself', async () => {
    const { a, b, settle, hub } = pair()
    await a.client.load(); await b.client.load()
    ;(a.live.state as { selectedId?: string }).selectedId = 't'
    await a.client.save(''); await settle()
    expect((b.live.state as { selectedId?: string }).selectedId).toBeUndefined()
    expect(JSON.parse(hub.load().text!).selectedId).toBe('t')
  })
})
