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

  it('keeps when a task was created (for the usage statistics), and copes with older saves that have none', () => {
    const out = deserialize(serialize([project([makeTask({ id: 'a', createdAt: 1_700_000_000_000 }), makeTask({ id: 'b' })])], undefined))
    expect(out.projects[0].tasks[0].createdAt).toBe(1_700_000_000_000)
    expect(out.projects[0].tasks[1].createdAt).toBeUndefined()
  })

  it('keeps a project’s dev command (even "don’t start one") and a task’s pending question, but not a running dev server', () => {
    const p = { ...project([makeTask({ id: 'a', awaitingDevCommand: true, devServer: { status: 'running', log: ['x'] } })]), devCommand: 'npm run dev' }
    const out = deserialize(serialize([p, { ...project([]), id: 'q', devCommand: '' }], undefined))
    expect(out.projects[0].devCommand).toBe('npm run dev')
    expect(out.projects[1].devCommand).toBe('')
    expect(out.projects[0].tasks[0].awaitingDevCommand).toBe(true)
    expect(out.projects[0].tasks[0].devServer).toBeUndefined()
  })

  it('keeps a draft review and the pull request it is for, but a request that was still being sent is no longer in flight', () => {
    const pullRequest = { url: 'https://github.com/o/r/pull/5', key: '#5', title: 'T' }
    const comments = [{ path: 'a.ts', line: 1, side: 'RIGHT' as const, body: 'x' }]
    const out = deserialize(serialize([project([makeTask({ id: 'a', pullRequest, reviewDraft: { comments, state: 'filing' } }), makeTask({ id: 'b', pullRequest, reviewDraft: { comments, state: 'filed', result: { pageUrl: 'p', placed: 1, unplaced: 0 } } })])], undefined))
    const [a, b] = out.projects[0].tasks
    expect(a.pullRequest).toEqual(pullRequest)
    expect(a.reviewDraft).toEqual({ comments })
    expect(b.reviewDraft?.state).toBe('filed')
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
    expect(busy.messages.at(-1)).toMatchObject({ kind: 'error', interrupted: true }) // so its last prompt can be resent
    expect(busy.messages[0]).toMatchObject({ kind: 'tool', status: 'error' }) // no tool is left "running" forever
    expect(idle.status).toBe('awaiting-input')
  })

  it('keeps the Engage conversation, and repairs it if the app closed while it was answering', () => {
    const engage = makeTask({ id: 'engage-a', status: 'running', checkout: { state: 'ready', path: '/c' }, messages: [{ kind: 'user', text: 'quiz me' }] })
    const [t] = deserialize(serialize([project([makeTask({ id: 'a', checkout: { state: 'ready', path: '/c' }, engage })])], undefined)).projects[0].tasks
    expect(t.engage?.messages[0]).toMatchObject({ kind: 'user', text: 'quiz me' })
    expect(t.engage?.status).toBe('error')
    expect(t.engage?.messages.at(-1)).toMatchObject({ kind: 'error', interrupted: true })
  })

  it('keeps finished Engage conversations', () => {
    const old = makeTask({ id: 'engage-a', name: 'Quiz', status: 'idle', checkout: { state: 'ready', path: '/c' }, messages: [{ kind: 'user', text: 'q' }] })
    const [t] = deserialize(serialize([project([makeTask({ id: 'a', engagements: [old] })])], undefined)).projects[0].tasks
    expect(t.engagements).toHaveLength(1)
    expect(t.engagements?.[0]).toMatchObject({ name: 'Quiz', status: 'idle' })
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

describe('persisted usage', () => {
  const win = { utilization: 0.4, resetsAt: 1_800_000_000, at: 1_799_990_000_000 }
  it('round-trips readings and calibration', () => {
    const usage = { fiveHour: win, sevenDay: { ...win, utilization: 0.3 }, lastRunEnd: win, calibration: { costUsd: 2, points: 9 } }
    expect(deserialize(serialize([], undefined, usage)).usage).toEqual(usage)
  })
  it('starts empty when nothing was saved (state from before this feature)', () => {
    expect(deserialize(serialize([], undefined)).usage).toEqual({ calibration: { costUsd: 0, points: 0 } })
  })
  it('drops malformed usage instead of failing to load', () => {
    const bad = JSON.stringify({ version: 1, projects: [], usage: { fiveHour: { utilization: 'x' }, sevenDay: null, calibration: { costUsd: -1, points: 'many' } } })
    expect(deserialize(bad).usage).toEqual({ calibration: { costUsd: 0, points: 0 } })
  })
  it('keeps a good window while dropping a bad one', () => {
    const mixed = JSON.stringify({ version: 1, projects: [], usage: { fiveHour: win, sevenDay: { utilization: NaN }, calibration: { costUsd: 1, points: 5 } } })
    const u = deserialize(mixed).usage
    expect(u.fiveHour).toEqual(win); expect(u.sevenDay).toBeUndefined(); expect(u.calibration).toEqual({ costUsd: 1, points: 5 })
  })
})

describe('persisted setup', () => {
  it('keeps the dev-server port and setup details', () => {
    const t = makeTask({ id: 'a', status: 'idle', devPort: 5412, setup: { command: 'npm ci', framework: 'Vite', log: ['ok'] }, checkout: { state: 'ready', path: '/c' } })
    const back = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [t] }], undefined)).projects[0].tasks[0]
    expect(back).toMatchObject({ devPort: 5412, setup: { command: 'npm ci', framework: 'Vite', log: ['ok'] } })
  })
  it('turns a setup interrupted by quitting into a usable checkout with a warning', () => {
    const t = makeTask({ id: 'a', status: 'running', checkout: { state: 'setup', path: '/c/a', log: ['installing…'] } })
    const back = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [t] }], undefined)).projects[0].tasks[0]
    expect(back.checkout).toEqual({ state: 'ready', path: '/c/a' })
    expect(back.status).toBe('idle')
    expect(back.setup?.error).toMatch(/interrupted/)
  })
  it('turns an install interrupted while the task was already usable into a plain ready checkout with a warning', () => {
    const t = makeTask({ id: 'a', status: 'idle', checkout: { state: 'ready', path: '/c/a', installing: { log: ['npm http fetch'] } } })
    const back = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [t] }], undefined)).projects[0].tasks[0]
    expect(back.checkout).toEqual({ state: 'ready', path: '/c/a' })
    expect(back.setup?.error).toMatch(/interrupted/)
  })
  it('adds no warning to a ready checkout that was not installing', () => {
    const t = makeTask({ id: 'a', status: 'idle', checkout: { state: 'ready', path: '/c/a' } })
    const back = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [t] }], undefined)).projects[0].tasks[0]
    expect(back.setup).toBeUndefined()
  })
})


describe('saved one-model limits', () => {
  it('survive a reload, without the malformed ones', () => {
    const good = { model: 'Fable', utilization: 0.78, resetsAt: 9, at: 1 }
    const saved = JSON.stringify({ version: 1, projects: [], usage: { modelWeeks: [good, { utilization: 1, resetsAt: 9, at: 1 }, null], calibration: { costUsd: 0, points: 0 } } })
    expect(deserialize(saved).usage.modelWeeks).toEqual([good])
  })
})
