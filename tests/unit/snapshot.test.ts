import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextTick, ref, watch } from 'vue'
import { StateHub } from '../../electron/stateHub'
import { applyOps, type Op } from '../../electron/stateOps'
import { serialize } from '../../src/model/persist'
import { identifyMessages, stateChanges, stateJson, stateObject } from '../../src/model/snapshot'
import type { Project, Task } from '../../src/model/types'
import { emptyUsage } from '../../src/model/usage'
import { SyncClient } from '../../src/platform/sync'
import { tmpDir } from './helpers'

const task = (id: string, messages: object[] = [{ kind: 'user', text: id }]) => ({ id, name: id, status: 'idle', draft: '', messages }) as unknown as Task
const project = (id: string, tasks: Task[]) => ({ id, name: id, gitUrl: 'u', tasks }) as Project
const make = () => ref([project('p', [task('one'), task('two')]), project('empty', [])])

describe('the saved state, read a task at a time', () => {
  it('is what serialize gives, with or without a selection and usage', () => {
    const projects = make()
    for (const [selected, usage] of [['one', emptyUsage()], [undefined, undefined]] as const) {
      expect(JSON.parse(stateJson(projects.value, selected, usage))).toEqual(JSON.parse(serialize(projects.value, selected, usage)))
      expect(JSON.parse(JSON.stringify(stateObject(projects.value, selected, usage)))).toEqual(JSON.parse(serialize(projects.value, selected, usage)))
    }
    expect(JSON.parse(stateJson([], undefined))).toEqual({ version: 1, projects: [] })
  })

  it('reads again only the task that changed', () => {
    const projects = make()
    const before = stateObject(projects.value, undefined)
    projects.value[0].tasks[0].draft = 'typing'
    const after = stateObject(projects.value, undefined)
    expect(after.projects[0].tasks[0]).toMatchObject({ draft: 'typing' })
    expect(after.projects[0].tasks[1]).toBe(before.projects[0].tasks[1])
  })

  it('says when there is something to save', async () => {
    const projects = make(), selected = ref<string>(), usage = ref(emptyUsage())
    let changes = 0
    watch(() => stateChanges(projects.value, selected.value, usage.value), () => changes++)
    const after = async (change: () => void) => { const n = changes; change(); await nextTick(); return changes - n }
    const first = () => projects.value[0].tasks[0]
    expect(await after(() => { first().draft = 'a' })).toBe(1)
    expect(await after(() => { (first().messages[0] as { text: string }).text = 'edited' })).toBe(1)
    expect(await after(() => { first().messages.push({ kind: 'user', text: 'more' }) })).toBe(1)
    expect(await after(() => { first().engage = task('engaged') })).toBe(1)
    expect(await after(() => { first().engage!.draft = 'deep' })).toBe(1)
    expect(await after(() => { projects.value[0].name = 'renamed' })).toBe(1)
    expect(await after(() => { projects.value[1].tasks.push(task('three')) })).toBe(1)
    expect(await after(() => { projects.value[1].tasks[0].draft = 'new task' })).toBe(1)
    expect(await after(() => { projects.value[0].tasks.reverse() })).toBe(1)
    expect(await after(() => { projects.value.pop() })).toBe(1)
    expect(await after(() => { selected.value = 'one' })).toBe(1)
    expect(await after(() => { usage.value.calibration.costUsd = 2 })).toBe(1)
    expect(await after(() => { first().draft = first().draft })).toBe(0)
  })

  it('gives messages an identity, in engagements too, including ones added later', () => {
    const projects = make()
    const t = () => projects.value[0].tasks[0]
    t().engage = task('e')
    t().engagements = [task('past')]
    let n = 0
    const identify = () => identifyMessages(projects.value, () => `m${++n}`)
    identify()
    expect(n).toBe(4)
    t().messages.push({ kind: 'user', text: 'later' })
    identify(); identify()
    expect(n).toBe(5)
    const saved = JSON.parse(stateJson(projects.value, undefined)).projects[0].tasks[0]
    expect([...saved.messages, ...saved.engage.messages, ...saved.engagements[0].messages].every((m: { _k?: string }) => m._k)).toBe(true)
  })

  it('stays right when shared: another client\'s changes do not get lost in what is remembered', async () => {
    const hub = new StateHub(path.join(tmpDir(), 'state.json'))
    const projects = make()
    let n = 0
    identifyMessages(projects.value, () => `m${++n}`)
    hub.replace(stateJson(projects.value, undefined))
    const sent: Op[][] = []
    const client = new SyncClient({ load: async () => hub.load('a'), send: async (base, ops) => { sent.push(ops); return hub.apply('a', base, structuredClone(ops)) } })
    client.connect(() => stateObject(projects.value, undefined), (ops) => applyOps({ get projects() { return projects.value } }, ops))
    await client.load()
    await client.flush()
    expect(sent).toEqual([])
    projects.value[0].tasks[0].draft = 'mine'
    await client.flush()
    expect(sent.at(-1)).toEqual([{ p: ['projects', { k: 'p' }, 'tasks', { k: 'one' }, 'draft'], set: 'mine' }])

    const theirs: Op[] = [{ p: ['projects', { k: 'p' }, 'tasks', { k: 'one' }, 'draft'], set: 'theirs' }]
    const { rev } = hub.apply('b', 1, theirs)
    await client.receive({ kind: 'state', rev, ops: theirs })
    expect(projects.value[0].tasks[0].draft).toBe('theirs')
    await client.flush()
    expect(sent).toHaveLength(1) // nothing to send back

    projects.value[0].tasks[0].draft = 'mine' // the value it had before theirs arrived
    await client.flush()
    expect(JSON.parse(hub.load().text!).projects[0].tasks[0].draft).toBe('mine')
  })
})
