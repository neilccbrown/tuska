import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTask } from './helpers'

/** The store talks to the host only through `platform`, so stub the Electron bridge it picks up. */
let repoState = { uncommitted: 0, unpushed: 0, stashes: 0 }
let repoStateError: string | undefined
let statsRequests: any[] = []
let statsReply: () => Promise<any>
let checks = 0

/** Loads the store once (modules are cached) and returns it with its state reset. */
let storePromise: Promise<typeof import('../../src/model/store')> | undefined
async function loadStore() {
  if (!storePromise) {
    // The platform is chosen when the store module loads, so the bridge must exist first.
    vi.stubGlobal('window', {
      addEventListener() {},
      electronAPI: {
        getRepoState: async () => { checks++; await new Promise((r) => setTimeout(r, 2)); if (repoStateError) throw new Error(repoStateError); return repoState },
        getRepoStats: async (r: any) => { statsRequests.push(r); return statsReply() },
        sendPrompt: async () => {}, loadState: async () => null, saveState: async () => {}, onAgentEvent: () => () => {}, onCloneProgress: () => () => {},
      },
    })
    storePromise = import('../../src/model/store').then(async (store) => {
      // Stub `document` only after Vue has loaded: Vue switches to its browser code path if it sees one.
      vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener() {} })
      await store.init()
      return store
    })
  }
  const store = await storePromise
  checks = 0; statsRequests = []
  repoState = { uncommitted: 0, unpushed: 0, stashes: 0 }; repoStateError = undefined
  statsReply = async () => ({ issues: 12, ciQueued: 2, ciRunning: 1, errors: {} })
  store.projects.value = []; store.projectStats.value = {}; store.archiveRequest.value = null; store.selectedId.value = undefined
  return store
}

const ready = (id: string, over = {}) => makeTask({ id, status: 'awaiting-input', checkout: { state: 'ready', path: `/c/${id}` }, ...over })

describe('archiving', () => {
  let S: Awaited<ReturnType<typeof loadStore>>
  const task = (id: string) => S.projects.value[0].tasks.find((t) => t.id === id)!
  beforeEach(async () => {
    S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('clean'), ready('dirty'), ready('busy', { status: 'running' }), makeTask({ id: 'nocheckout', status: 'idle' })] }]
  })

  it('archives a clean task straight away', async () => {
    await S.requestArchive(task('clean'))
    expect(task('clean').archived).toBe(true)
    expect(S.archiveRequest.value).toBeNull()
  })
  it('asks first when there is unsaved work, and archives only after confirmation', async () => {
    repoState = { uncommitted: 2, unpushed: 1, stashes: 0 }
    S.selectedId.value = 'dirty'
    await S.requestArchive(task('dirty'))
    expect(task('dirty').archived).toBeFalsy()
    expect(S.archiveRequest.value).toEqual({ taskId: 'dirty', state: repoState })
    S.confirmArchive()
    expect(task('dirty').archived).toBe(true)
    expect(S.selectedId.value).toBeUndefined() // the archived task is deselected
  })
  it('leaves the task alone when cancelled', async () => {
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    await S.requestArchive(task('dirty'))
    S.cancelArchive()
    expect(task('dirty').archived).toBeFalsy()
    expect(S.archiveRequest.value).toBeNull()
  })
  it('asks (rather than assuming it is safe) when the check itself fails', async () => {
    repoStateError = 'not a git repository'
    await S.requestArchive(task('clean'))
    expect(task('clean').archived).toBeFalsy()
    expect(S.archiveRequest.value?.error).toMatch(/not a git/)
  })
  it('does not archive, or even check, a running task', async () => {
    await S.requestArchive(task('busy'))
    expect(task('busy').archived).toBeFalsy()
    expect(checks).toBe(0)
  })
  it('archives a task with no checkout without checking', async () => {
    await S.requestArchive(task('nocheckout'))
    expect(task('nocheckout').archived).toBe(true)
    expect(checks).toBe(0)
  })
  it('ignores a double-click while a check is in flight', async () => {
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    await Promise.all([S.requestArchive(task('dirty')), S.requestArchive(task('dirty'))])
    expect(checks).toBe(1)
  })
  it('restores an archived task', async () => {
    await S.requestArchive(task('clean'))
    S.unarchive(task('clean'))
    expect(task('clean').archived).toBe(false)
  })
})

describe('project status', () => {
  it('reads issues from upstream and CI from origin', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git', 'https://github.com/up/stream.git')
    await vi.waitFor(() => expect(S.projectStats.value[S.projects.value[0].id]?.loading).toBe(false))
    expect(statsRequests.at(-1)).toEqual({ issuesUrl: 'https://github.com/up/stream.git', ciUrl: 'https://github.com/me/fork.git' })
    expect(S.projectStats.value[S.projects.value[0].id].issues).toBe(12)
  })
  it('uses origin for both when there is no upstream, and when upstream is cleared', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git', 'https://github.com/up/stream.git')
    const id = S.projects.value[0].id
    S.updateProject(id, 'https://github.com/me/fork.git', undefined)
    await vi.waitFor(() => expect(statsRequests.at(-1)).toEqual({ issuesUrl: 'https://github.com/me/fork.git', ciUrl: 'https://github.com/me/fork.git' }))
    expect(S.projects.value[0].upstreamUrl).toBeUndefined()
  })
  it('keeps the last good figures when a refresh fails', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git')
    const id = S.projects.value[0].id
    await vi.waitFor(() => expect(S.projectStats.value[id]?.issues).toBe(12))
    statsReply = async () => { throw new Error('backend down') }
    await S.refreshStats(id)
    expect(S.projectStats.value[id]).toMatchObject({ issues: 12, failure: 'backend down', loading: false })
  })
})

describe('sending a prompt', () => {
  it('gives a new task a provisional title and description from the first prompt, and marks it running', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1', { status: 'idle' })] }]
    const t = S.projects.value[0].tasks[0]
    t.draft = '  Please investigate why the nightly build intermittently fails on the Windows runner  '
    S.sendPrompt(t)
    expect(t.status).toBe('running')
    expect(t.draft).toBe('')
    expect(t.title!.endsWith('…')).toBe(true)
    expect(t.title!.length).toBeLessThanOrEqual(41)
    expect(t.description).toBe('Please investigate why the nightly build intermittently fails on the Windows runner')
  })
  it('keeps the title the agent chose when the user sends a follow-up', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1', { title: 'Fix login', description: 'Stop the redirect.', status: 'done' })] }]
    const t = S.projects.value[0].tasks[0]
    t.draft = 'and also the logout page'
    S.sendPrompt(t)
    expect(t).toMatchObject({ title: 'Fix login', description: 'Stop the redirect.', status: 'running' })
  })
  it('clears a stale reported state so an old "resolved" cannot complete a new run', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1', { reportedState: 'resolved' })] }]
    const t = S.projects.value[0].tasks[0]
    t.draft = 'next'
    S.sendPrompt(t)
    expect(t.reportedState).toBeUndefined()
  })
  it('does nothing for an empty prompt or while already running', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1'), ready('t2', { status: 'running' })] }]
    const [a, b] = S.projects.value[0].tasks
    a.draft = '   '; S.sendPrompt(a)
    b.draft = 'hello'; S.sendPrompt(b)
    expect(a.messages).toHaveLength(0)
    expect(b.messages).toHaveLength(0)
  })
})
