import { describe, expect, it } from 'vitest'
import { taskCost } from '../../src/model/cost'
import { deserialize, serialize } from '../../src/model/persist'
import type { Project } from '../../src/model/types'
import { makeTask } from './helpers'

const project = (tasks: any[]): Project => ({ id: 'p', name: 'P', gitUrl: 'u', upstreamUrl: 'up', tasks })

describe('persistence', () => {
  it('round-trips projects, tasks, session ids, archive flag and selection', () => {
    const t = makeTask({ id: 'a', status: 'awaiting-input', archived: true, sessionStarted: true, draft: 'unsent', messages: [{ kind: 'user', text: 'hi' }] })
    const out = deserialize(serialize([project([t])], 'a'))
    expect(out.selectedId).toBe('a')
    expect(out.projects[0].upstreamUrl).toBe('up')
    expect(out.projects[0].tasks[0]).toMatchObject({ id: 'a', archived: true, sessionId: 's', sessionStarted: true, draft: 'unsent' })
  })

  it.each([[null], ['garbage'], ['{"version":99,"projects":[]}'], ['{"version":1}']])('starts empty for unusable state %j', (text) => {
    expect(deserialize(text as string | null).projects).toEqual([])
  })

  it('repairs tasks that were mid-flight when the app closed', () => {
    const state = serialize([project([
      makeTask({ id: 'cloning', status: 'running', checkout: { state: 'cloning', log: [], percent: 40 } }),
      makeTask({ id: 'busy', status: 'running', checkout: { state: 'ready', path: '/c' }, messages: [{ kind: 'tool', id: 'x', name: 'Bash', input: {}, status: 'running' }] }),
      makeTask({ id: 'idle', status: 'awaiting-input', checkout: { state: 'ready', path: '/c' } }),
    ])], undefined)
    const [cloning, busy, idle] = deserialize(state).projects[0].tasks
    expect(cloning).toMatchObject({ status: 'error', checkout: { state: 'error' } })
    expect(busy.status).toBe('error')
    expect(busy.messages.at(-1)).toMatchObject({ kind: 'error' })
    expect(busy.messages[0]).toMatchObject({ kind: 'tool', status: 'error' }) // no tool is left "running" forever
    expect(idle.status).toBe('awaiting-input')
  })

  it('upgrades tool items saved in the old { name, detail } shape', () => {
    const old = { version: 1, projects: [project([{ id: 'a', name: 'A', status: 'idle', sessionId: 's', sessionStarted: true, draft: '', messages: [{ kind: 'tool', name: 'Bash', detail: 'ls' }] }])] }
    const t = deserialize(JSON.stringify(old)).projects[0].tasks[0]
    expect(t.messages[0]).toMatchObject({ kind: 'tool', status: 'ok', input: { detail: 'ls' } })
  })

  it('converts old summaries that stored the cumulative cost, and is stable on reload', () => {
    const old = { version: 1, projects: [project([{ id: 'a', name: 'A', status: 'idle', sessionId: 's', sessionStarted: true, draft: '', messages: [
      { kind: 'summary', ok: true, durationMs: 1, costUsd: 0.05, turns: 1, denials: [] },
      { kind: 'summary', ok: true, durationMs: 1, costUsd: 0.12, turns: 3, denials: [] },
    ] }])] }
    const once = deserialize(JSON.stringify(old)).projects[0]
    expect(taskCost(once.tasks[0]).usd).toBeCloseTo(0.12)
    const twice = deserialize(serialize([once], undefined)).projects[0]
    expect(taskCost(twice.tasks[0]).usd).toBeCloseTo(0.12)
  })

  it('cancels approvals nobody can answer any more, and reports them so a live run can be told no', () => {
    const pending = { kind: 'approval', id: 'q1', toolName: 'Bash', input: {}, key: 'k', state: 'pending' }
    const answered = { kind: 'approval', id: 'q2', toolName: 'Bash', input: {}, key: 'k', state: 'allowed' }
    const out = deserialize(serialize([project([makeTask({ id: 'a', status: 'awaiting-input', messages: [pending, answered] as any })])], undefined))
    expect(out.orphanedApprovals).toEqual(['q1'])
    expect(out.projects[0].tasks[0].messages.map((m: any) => m.state)).toEqual(['cancelled', 'allowed'])
  })
  it('keeps remembered approvals across a reload', () => {
    const t = makeTask({ id: 'a', allowedActions: ['Bash\n{"command":"make test"}'] })
    expect(deserialize(serialize([project([t])], undefined)).projects[0].tasks[0].allowedActions).toEqual(['Bash\n{"command":"make test"}'])
  })
})
