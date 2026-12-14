import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deserialize, serialize } from '../../src/model/persist'
import { canResend, queueHeld } from '../../src/model/taskState'
import type { Task } from '../../src/model/types'
import { makeTask } from './helpers'

/** The store talks to the host only through `platform`, so stub the Electron bridge it picks up. */
let repoState = { uncommitted: 0, unpushed: 0, stashes: 0 }
let repoStateError: string | undefined
let statsRequests: any[] = []
let statsReply: () => Promise<any>
let checks = 0
let removed: string[] = []
let removeFails = false
let removeForce: (boolean | undefined)[] = []
let sent: any[] = []
let attached: any[] = []
let devStarts: any[] = []
let devStops: string[] = []
let devStartFails: string | undefined
let savedState: string | null = null
let saves: string[] = []
let answers: any[] = []
let answerFails = false
let drafts: any[] = []
let draftReply: any = { pageUrl: 'https://github.com/o/r/pull/5/files', placed: 1, unplaced: 0 }
let cloneImpl: (taskId: string) => Promise<string>
let setupImpl: (taskId: string, cwd: string, taken: number[], phase?: string) => Promise<any>
let setupCalls: { taskId: string; cwd: string; taken: number[]; phase?: string; fastInstall?: boolean }[] = []
let updateImpl: (cwd: string) => Promise<{ changed: boolean }>
let updateCalls: string[] = []
let cancelled: string[] = []
let progressCb: ((msg: { taskId: string; line: string }) => void) | undefined
/** The bridge delivers agent events as { taskId, event } messages. */
let agentCb: ((msg: { taskId: string; event: unknown }) => void) | undefined
const visibilityHandlers: (() => void)[] = []
const visibilityHandler = () => visibilityHandlers.forEach((h) => h())
let focusHandler: (() => void) | undefined
let planetRefreshes: [string, number][] = []
let planetUpstreams: (string | undefined)[] = []
let cloneCalls: [string, string | undefined][] = []
let repoStateCalls: [string, string | undefined, boolean | undefined][] = []
let planetRefreshReply = false
let originChanges: [string, string][] = []
let originReply: any = { ok: true, updated: 0 }
let steers: any[] = []
let interrupts: string[] = []
let steerReply: boolean | Error = true
let usageProbes: (string | undefined)[] = []
let usageReply: any[] = [{ type: 'quota', fiveHour: { utilization: 0.4, resetsAt: 4_000_000_000 } }]
const doc = { visibilityState: 'visible' as 'visible' | 'hidden', focused: true, hasFocus() { return this.focused }, addEventListener: (_: string, cb: () => void) => { visibilityHandlers.push(cb) } }

/** Loads the store once (modules are cached) and returns it with its state reset. */
let storePromise: Promise<typeof import('../../src/model/store')> | undefined
async function loadStore() {
  if (!storePromise) {
    // The platform is chosen when the store module loads, so the bridge must exist first.
    vi.stubGlobal('window', {
      addEventListener: (type: string, cb: () => void) => { if (type === 'focus') focusHandler = cb },
      electronAPI: {
        refreshPlanet: async (url: string, minutes: number, upstream?: string) => { planetRefreshes.push([url, minutes]); planetUpstreams.push(upstream); return planetRefreshReply },
        getRepoState: async (cwd: string, target?: string, fetchFromPlanet?: boolean) => { checks++; repoStateCalls.push([cwd, target, fetchFromPlanet]); await new Promise((r) => setTimeout(r, 2)); if (repoStateError) throw new Error(repoStateError); return repoState },
        removeCheckout: async (cwd: string, force?: boolean) => { removed.push(cwd); removeForce.push(force); if (removeFails) throw new Error('busy') },
        getRepoStats: async (r: any) => { statsRequests.push(r); return statsReply() },
        changeOrigin: async (o: string, n: string) => { originChanges.push([o, n]); if (originReply instanceof Error) throw originReply; return originReply },
        cloneRepo: (id: string, url: string, upstream?: string) => { cloneCalls.push([url, upstream]); return cloneImpl(id) },
        cancelClone: async (id: string) => { cancelled.push(id) },
        updateCheckout: (cwd: string) => { updateCalls.push(cwd); return updateImpl(cwd) },
        setupCheckout: (taskId: string, cwd: string, taken: number[], phase?: string, fastInstall?: boolean) => { setupCalls.push({ taskId, cwd, taken, phase, fastInstall }); return setupImpl(taskId, cwd, taken, phase) },
        probeUsage: async (harness?: string) => { usageProbes.push(harness); return usageReply },
        sendPrompt: async (r: any) => { sent.push(r) },
        steerAgent: async (r: any) => { steers.push(r); if (steerReply instanceof Error) throw steerReply; return steerReply },
        interruptAgent: async (id: string) => { interrupts.push(id); return true },
        createDraftReview: async (r: any) => { drafts.push(r); if (draftReply instanceof Error) throw draftReply; return draftReply },
        attachFile: async (r: any) => { attached.push(r); return { path: `.tuska-attachments/${r.name}`, name: r.name, size: atob(r.data).length } },
        startDevServer: async (r: any) => { devStarts.push(r); if (devStartFails) throw new Error(devStartFails) },
        stopDevServer: async (id: string) => { devStops.push(id) },
        respondApproval: async (id: string, d: any) => { answers.push([id, d]); if (answerFails) throw new Error('no longer pending') },
        loadState: async () => savedState, saveState: async (text: string) => { saves.push(text) }, onAgentEvent: (cb: any) => { agentCb = cb; return () => {} }, onCloneProgress: (cb: any) => { progressCb = cb; return () => {} },
      },
    })
    storePromise = import('../../src/model/store').then(async (store) => {
      // Stub `document` only after Vue has loaded: Vue switches to its browser code path if it sees one.
      vi.stubGlobal('document', doc)
      await store.init()
      return store
    })
  }
  const store = await storePromise
  doc.visibilityState = 'visible'; doc.focused = true
  planetRefreshes = []; planetRefreshReply = false; planetUpstreams = []; cloneCalls = []; repoStateCalls = []
  setupCalls = []; updateCalls = []; cancelled = []; updateImpl = async () => ({ changed: false })
  cloneImpl = async (id) => `/c/${id}`
  setupImpl = async () => ({ log: [], restored: [], hidden: [] })
  removed = []; removeForce = []; removeFails = false
  devStarts = []; devStops = []; devStartFails = undefined; savedState = null; saves = []
  steers = []; interrupts = []; steerReply = true
  checks = 0; statsRequests = []; sent = []; attached = []; answers = []; answerFails = false; drafts = []; draftReply = { pageUrl: 'https://github.com/o/r/pull/5/files', placed: 1, unplaced: 0 }
  repoState = { uncommitted: 0, unpushed: 0, stashes: 0 }; repoStateError = undefined
  statsReply = async () => ({ issues: 12, ciQueued: 2, ciRunning: 1, errors: {} })
  store.projects.value = []; store.projectStats.value = {}; store.archiveRequest.value = null; store.selectedId.value = undefined
  return store
}

const ready = (id: string, over = {}) => makeTask({ id, status: 'awaiting-input', checkout: { state: 'ready', path: `/c/${id}` }, ...over })

describe('archiving', () => {
  let S: Awaited<ReturnType<typeof loadStore>>
  const used = { messages: [{ kind: 'user' as const, text: 'hi' }] } // blank sessions are deleted rather than archived
  const task = (id: string) => S.projects.value[0].tasks.find((t) => t.id === id)!
  beforeEach(async () => {
    S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('clean', used), ready('dirty', used), ready('busy', { status: 'running' }), makeTask({ id: 'nocheckout', status: 'idle', messages: [{ kind: 'user', text: 'hi' }] }), ready('blank', { messages: [] })] }]
  })

  it('archives a clean task straight away', async () => {
    await S.requestArchive(task('clean'))
    expect(task('clean').archived).toBe(true)
    expect(S.archiveRequest.value).toBeNull()
  })
  it('removes a blank session entirely instead of archiving it', async () => {
    S.selectedId.value = 'blank'
    await S.requestArchive(task('blank'))
    expect(S.projects.value[0].tasks.some((t) => t.id === 'blank')).toBe(false)
    expect(S.selectedId.value).toBeUndefined()
  })
  it('asks first when there is unsaved work, and archives only after confirmation', async () => {
    repoState = { uncommitted: 2, unpushed: 1, stashes: 0 }
    S.selectedId.value = 'dirty'
    await S.requestArchive(task('dirty'))
    expect(task('dirty').archived).toBeFalsy()
    expect(S.archiveRequest.value).toEqual({ taskId: 'dirty', state: repoState, via: 'archive' })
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
  it('cancels a clone in progress and deletes the blank task', async () => {
    let reject!: (e: Error) => void
    cloneImpl = () => new Promise((_, r) => { reject = r })
    S.addTask('p')
    const t = S.projects.value[0].tasks.find((x) => x.checkout?.state === 'cloning')!
    await S.requestArchive(t)
    expect(S.projects.value[0].tasks.some((x) => x.id === t.id)).toBe(false)
    reject(new Error('Cancelled'))
    await new Promise((r) => setTimeout(r, 5))
    expect(setupCalls).toEqual([])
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
  it('deletes the working copy of a clean task automatically', async () => {
    await S.requestArchive(task('clean'))
    expect(removed).toEqual(['/c/clean'])
    expect(removeForce).toEqual([false]) // never forced: the backend double-checks for unsaved work
    expect(task('clean').checkout).toEqual({ state: 'removed' })
  })
  it('keeps the working copy after a warning unless the user opts to delete it', async () => {
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    await S.requestArchive(task('dirty'))
    await S.confirmArchive(false)
    expect(removed).toEqual([])
    expect(task('dirty').checkout?.state).toBe('ready')
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    S.unarchive(task('dirty'))
    await S.requestArchive(task('dirty'))
    await S.confirmArchive(true)
    expect(removed).toEqual(['/c/dirty'])
    expect(removeForce).toEqual([true]) // the user saw the warning and chose to delete
    expect(task('dirty').checkout?.state).toBe('removed')
  })
  it('still archives, keeping the working copy, if deletion fails', async () => {
    removeFails = true
    await S.requestArchive(task('clean'))
    expect(task('clean').archived).toBe(true)
    expect(task('clean').checkout?.state).toBe('ready')
  })
  it('reports a delete that failed, once for each task, until dismissed or a later delete works', async () => {
    removeFails = true
    await S.requestArchive(task('clean'))
    await new Promise((r) => setTimeout(r, 0))
    S.unarchive(task('clean'))
    await S.requestArchive(task('clean'))
    await new Promise((r) => setTimeout(r, 0))
    expect(S.removalFailures.value).toEqual([{ taskId: 'clean', task: 'Task 1', path: '/c/clean', error: 'busy' }])
    S.dismissRemovalFailure('clean')
    expect(S.removalFailures.value).toEqual([])

    S.unarchive(task('clean'))
    await S.requestArchive(task('clean'))
    await new Promise((r) => setTimeout(r, 0))
    removeFails = false
    S.unarchive(task('clean'))
    await S.requestArchive(task('clean'))
    await new Promise((r) => setTimeout(r, 0))
    expect(S.removalFailures.value).toEqual([])
  })
  it('archives immediately while a slow working-copy delete carries on in the background', async () => {
    let finish!: () => void
    const gate = new Promise<void>((r) => { finish = r })
    const orig = (window as any).electronAPI.removeCheckout
    ;(window as any).electronAPI.removeCheckout = async (cwd: string) => { await gate; return orig(cwd) }
    try {
      await S.requestArchive(task('clean'))
      expect(task('clean').archived).toBe(true) // not held up by the delete
      expect(task('clean').checkout?.state).toBe('ready')
      finish()
      await new Promise((r) => setTimeout(r, 0))
      expect(task('clean').checkout).toEqual({ state: 'removed' })
    } finally {
      ;(window as any).electronAPI.removeCheckout = orig
    }
  })
  it('restores an archived task', async () => {
    await S.requestArchive(task('clean'))
    S.unarchive(task('clean'))
    expect(task('clean').archived).toBe(false)
  })
})

describe('changing a project\'s origin', () => {
  it('moves the project to the new URL only when the platform accepts it', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/old.git')
    const p = S.projects.value[0]
    originChanges = []; originReply = { ok: true, updated: 2 }
    expect(await S.changeProjectOrigin(p.id, 'https://github.com/me/new.git')).toEqual({ ok: true, updated: 2 })
    expect(originChanges).toEqual([['https://github.com/me/old.git', 'https://github.com/me/new.git']])
    expect(p.gitUrl).toBe('https://github.com/me/new.git')
  })
  it('leaves the URL alone when the histories are unrelated, and when the new repository cannot be reached', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/old.git')
    const p = S.projects.value[0]
    originReply = { ok: false, reason: 'unrelated' }
    expect(await S.changeProjectOrigin(p.id, 'https://github.com/other/thing.git')).toEqual({ ok: false, reason: 'unrelated' })
    expect(p.gitUrl).toBe('https://github.com/me/old.git')
    originReply = new Error('Repository not found')
    await expect(S.changeProjectOrigin(p.id, 'https://github.com/me/missing.git')).rejects.toThrow('Repository not found')
    expect(p.gitUrl).toBe('https://github.com/me/old.git')
    originReply = { ok: true, updated: 0 }
  })
})

describe('project status', () => {
  it('reads issues from upstream and CI from origin', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git', 'https://github.com/up/stream.git')
    await vi.waitFor(() => expect(S.projectStats.value[S.projects.value[0].id]?.loading).toBe(false))
    expect(statsRequests).toContainEqual({ issuesUrl: 'https://github.com/up/stream.git', ciUrl: 'https://github.com/me/fork.git' })
    expect(statsRequests).toContainEqual({ ciUrl: 'https://github.com/up/stream.git' }) // upstream's CI, shown after origin's
    expect(S.projectStats.value[S.projects.value[0].id].issues).toBe(12)
  })
  it('uses origin for both when there is no upstream, and when upstream is cleared', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git', 'https://github.com/up/stream.git')
    const id = S.projects.value[0].id
    S.setUpstreamUrl(id, '')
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
  it('sends the task’s coding agent, and Claude’s model and effort only to Claude', async () => {
    const S = await loadStore()
    const settings = await import('../../src/model/settings')
    settings.aiDefaults.value = { model: 'opus', effort: 'high' }
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('c', { status: 'idle' }), ready('g', { status: 'idle', harness: 'copilot' })] }]
    sent = []
    for (const t of S.projects.value[0].tasks) { t.draft = 'go'; S.sendPrompt(t) }
    expect(sent.find((r) => r.taskId === 'c')).toMatchObject({ harness: undefined, model: 'opus', effort: 'high' })
    expect(sent.find((r) => r.taskId === 'g')).toMatchObject({ harness: 'copilot', model: undefined, effort: undefined })
    settings.aiDefaults.value = { model: '', effort: '' }
    for (const id of ['c', 'g']) agentCb!({ taskId: id, event: { type: 'process_exit', code: 0, stderr: '' } }) // end the runs, so they do not count as overlapping later ones
  })
  it('saves a sent prompt at once, so a window that dies right after sending does not bring the old draft back', async () => {
    const S = await loadStore()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t', { status: 'idle' })] }]
      const t = S.projects.value[0].tasks[0]
      t.draft = 'endless'
      await vi.advanceTimersByTimeAsync(500) // the draft is saved, as it is a moment after typing
      saves = []
      S.sendPrompt(t)
      await vi.advanceTimersByTimeAsync(10) // not the 400 ms the ordinary save waits
      const last = JSON.parse(saves.at(-1) ?? 'null')
      expect(last?.projects[0].tasks[0]).toMatchObject({ draft: '', messages: [{ kind: 'user', text: 'endless' }] })
      agentCb!({ taskId: 't', event: { type: 'process_exit', code: 0, stderr: '' } })
    } finally { vi.useRealTimers() }
  })
  it('makes a new task with the project’s coding agent, which it keeps if the project changes', async () => {
    const S = await loadStore()
    cloneImpl = () => new Promise(() => {})
    S.projects.value = [{ id: 'pc', name: 'PC', gitUrl: 'u', harness: 'copilot', tasks: [] }, { id: 'pd', name: 'PD', gitUrl: 'u', tasks: [] }]
    S.addTask('pc'); S.addTask('pd')
    const [copilot, dflt] = [S.projects.value[0].tasks[0], S.projects.value[1].tasks[0]]
    expect([copilot.harness, dflt.harness]).toEqual(['copilot', undefined])
    S.projects.value[0].harness = undefined
    expect(copilot.harness).toBe('copilot')
  })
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

describe('queued messages', () => {
  const finishRun = (id: string) => { agentCb!({ taskId: id, event: { type: 'result', ok: true, durationMs: 1, turns: 1, costUsd: 0, totalCostUsd: 0, denials: [] } }); agentCb!({ taskId: id, event: { type: 'process_exit', code: 0, stderr: '' } }) }
  it('sends attached images inline and every attachment by path, also for a message that waited in the queue', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('att', { status: 'idle' })] }]
    const t = S.projects.value[0].tasks[0]
    const file = (name: string, type: string, bytes: number) => ({ name, type, arrayBuffer: async () => new Uint8Array(bytes).buffer }) as unknown as File
    await S.attachFile(t, file('shot.png', 'image/png', 3))
    await S.attachFile(t, file('notes.txt', 'text/plain', 2))
    await S.attachFile(t, file('huge.png', 'image/png', 4 * 1024 * 1024))
    expect(t.attachments!.map((a) => [a.name, !!a.inline])).toEqual([['shot.png', true], ['notes.txt', false], ['huge.png', false]])
    t.draft = 'look'; sent = []
    S.sendPrompt(t)
    expect(sent[0].images).toEqual(['.tuska-attachments/shot.png'])
    expect(sent[0].prompt).toContain('- .tuska-attachments/shot.png (image, attached to this message)')
    expect(sent[0].prompt).toContain('- .tuska-attachments/notes.txt\n')
    expect(t.attachments).toBeUndefined()
    // Now busy: the next message waits, keeping its images, and goes out with them.
    await S.attachFile(t, file('b.png', 'image/png', 3)); t.draft = 'again'
    S.sendPrompt(t)
    expect(t.queued![0].images).toEqual(['.tuska-attachments/b.png'])
    finishRun('att')
    expect(sent[1].images).toEqual(['.tuska-attachments/b.png'])
    finishRun('att')
  })
  it('sends an attachment on its own, without text, and none when the checkout is not ready', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('only', { status: 'idle' }), ready('cloning2', { status: 'idle', checkout: { state: 'cloning', percent: 5, log: [] } })] }]
    const [t, c] = S.projects.value[0].tasks
    const f = { name: 'a.txt', type: 'text/plain', arrayBuffer: async () => new Uint8Array(1).buffer } as unknown as File
    await S.attachFile(c, f)
    expect(c.attachments).toBeUndefined()
    await S.attachFile(t, f)
    sent = []
    S.sendPrompt(t)
    expect(sent[0].prompt).toBe('Attached files (in the working copy; read them as needed):\n- .tuska-attachments/a.txt')
    expect(sent[0].images).toBeUndefined()
    S.removeAttachment(t, 'x'); finishRun('only')
  })
  describe('force send', () => {
    const busyWithTwo = async (id: string) => {
      const S = await loadStore()
      S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready(id, { status: 'running' })] }]
      const t = S.projects.value[0].tasks[0]
      for (const text of ['one', 'two']) { t.draft = text; S.sendPrompt(t) }
      sent = []
      return { S, t }
    }
    const texts = (t: { queued?: { text: string }[] }) => t.queued?.map((q) => q.text)
    // Ends the runs these leave going, which would otherwise count as overlapping later tests' runs.
    afterEach(async () => {
      const S = await loadStore()
      for (const id of ['f1', 'f2refuses', 'f2fails', 'f3']) for (let i = 0; i < 2; i++) { S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready(id, { status: 'running' })] }]; finishRun(id) }
    })

    it('gives the message to the running agent, leaving the others queued', async () => {
      const { S, t } = await busyWithTwo('f1')
      await S.forceSend(t, t.queued![1].id)
      expect(steers.map((r) => [r.taskId, r.prompt])).toEqual([['f1', 'two']])
      expect(t.messages.at(-1)).toMatchObject({ kind: 'user', text: 'two' })
      expect(texts(t)).toEqual(['one'])
      expect([sent.length, interrupts.length]).toEqual([0, 0])
    })
    it.each([['refuses', false], ['fails', new Error('gone')]])('interrupts and sends it next when the agent %s', async (_, reply) => {
      const { S, t } = await busyWithTwo(`f2${_}`)
      steerReply = reply
      await S.forceSend(t, t.queued![1].id)
      expect(interrupts).toEqual([t.id])
      expect(texts(t)).toEqual(['two', 'one'])
      expect(t.messages).toHaveLength(0)
      agentCb!({ taskId: t.id, event: { type: 'process_exit', code: null, stderr: '', interrupted: true } })
      expect(sent.map((r) => r.prompt)).toEqual(['two'])
      expect(texts(t)).toEqual(['one'])
    })
    it('sends it as an ordinary prompt when the agent is not working, and ignores a message already gone', async () => {
      const { S, t } = await busyWithTwo('f3')
      const id = t.queued![1].id
      t.status = 'error'
      await S.forceSend(t, id)
      await S.forceSend(t, id)
      expect(sent.map((r) => r.prompt)).toEqual(['two'])
      expect([steers.length, interrupts.length]).toEqual([0, 0])
      expect(texts(t)).toEqual(['one'])
    })
  })
  it('holds messages sent while busy, lets any be cancelled, and sends the rest in order as the agent frees up', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('q1', { status: 'running' })] }]
    const t = S.projects.value[0].tasks[0]
    sent = []
    for (const text of ['one', 'two', 'three']) { t.draft = text; S.sendPrompt(t) }
    expect(t.draft).toBe('')
    expect(t.queued!.map((q) => q.text)).toEqual(['one', 'two', 'three'])
    expect(t.messages).toHaveLength(0)
    S.cancelQueued(t, t.queued![1].id)
    finishRun('q1')
    expect(sent.map((r) => r.prompt)).toEqual(['one'])
    expect(t.queued!.map((q) => q.text)).toEqual(['three'])
    expect(t.status).toBe('running')
    finishRun('q1')
    expect(sent.map((r) => r.prompt)).toEqual(['one', 'three'])
    expect(t.queued).toBeUndefined()
    finishRun('q1')
  })

  const failRun = (id: string) => { agentCb!({ taskId: id, event: { type: 'result', ok: false, error: 'Prompt is too long', durationMs: 1, turns: 1, costUsd: 0, totalCostUsd: 0, denials: [] } }); agentCb!({ taskId: id, event: { type: 'process_exit', code: 1, stderr: '' } }) }
  const queueBehind = (S: Awaited<ReturnType<typeof loadStore>>, t: Task, texts: string[]) => { for (const text of texts) { t.draft = text; S.sendPrompt(t) } }

  it('holds the queue after a failed run until the user sends it on, after which the rest follow as usual', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('h1', { status: 'running' })] }]
    const t = S.projects.value[0].tasks[0]
    sent = []
    queueBehind(S, t, ['one', 'two'])
    expect(queueHeld(t)).toBe(false) // waiting behind a working agent is not being held
    failRun('h1')
    expect(t.status).toBe('error')
    expect(sent).toHaveLength(0)
    expect(t.queued!.map((q) => q.text)).toEqual(['one', 'two'])
    expect(queueHeld(t)).toBe(true)

    S.releaseQueue(t)
    expect(sent.map((r) => r.prompt)).toEqual(['one'])
    expect(t.queued!.map((q) => q.text)).toEqual(['two'])
    expect(t.status).toBe('running')
    expect(queueHeld(t)).toBe(false)
    S.releaseQueue(t) // pressed again while the released message runs: nothing more goes out early
    expect(sent.map((r) => r.prompt)).toEqual(['one'])

    finishRun('h1')
    expect(sent.map((r) => r.prompt)).toEqual(['one', 'two'])
    expect(t.queued).toBeUndefined()
    finishRun('h1')
  })

  it('holds the queue again if a released message fails too', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('h2', { status: 'running' })] }]
    const t = S.projects.value[0].tasks[0]
    sent = []
    queueBehind(S, t, ['one', 'two'])
    failRun('h2')
    S.releaseQueue(t)
    failRun('h2')
    expect(sent.map((r) => r.prompt)).toEqual(['one'])
    expect(t.queued!.map((q) => q.text)).toEqual(['two'])
    expect(queueHeld(t)).toBe(true)
  })

  it('stops holding once every held message is cancelled', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('h3', { status: 'running' })] }]
    const t = S.projects.value[0].tasks[0]
    sent = []
    queueBehind(S, t, ['one'])
    failRun('h3')
    S.cancelQueued(t, t.queued![0].id)
    expect(queueHeld(t)).toBe(false)
    S.releaseQueue(t)
    expect(sent).toHaveLength(0)
  })

  it('Send now does nothing when the queue is not held, or the checkout is not ready', async () => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [
      ready('n1'), // nothing queued
      ready('n2', { status: 'running', queued: [{ id: 'a', text: 'busy' }] }), // queued behind a working agent
      ready('n3', { status: 'awaiting-input', queued: [{ id: 'b', text: 'exiting' }] }), // the run finished and its exit will send it
      ready('n4', { status: 'error', queued: [{ id: 'c', text: 'moved' }], checkout: { state: 'error', error: 'gone' } }),
    ] }]
    sent = []
    for (const t of S.projects.value[0].tasks) S.releaseQueue(t)
    expect(sent).toHaveLength(0)
    expect(S.projects.value[0].tasks.map((t) => t.queued?.length ?? 0)).toEqual([0, 1, 1, 1])
  })
})

describe('manually editing a file in the task', () => {
  const setup = async (over = {}) => {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1', { status: 'idle', ...over })] }]
    return { S, t: S.projects.value[0].tasks[0] }
  }
  it('recalculates the +/- counts after a save', async () => {
    const { S, t } = await setup()
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0, added: 3, removed: 1 } as typeof repoState
    S.noteManualEdit(t, 'src/a.ts')
    await vi.waitFor(() => expect(S.repoStates.value.t1).toMatchObject({ added: 3, removed: 1 }))
  })
  it('describes a task that only has manual edits, naming each file once', async () => {
    const { S, t } = await setup()
    S.noteManualEdit(t, 'src/a.ts')
    expect(t.description).toBe('Manually edited a.ts')
    S.noteManualEdit(t, 'docs/b.md')
    S.noteManualEdit(t, 'src/a.ts')
    expect(t.description).toBe('Manually edited a.ts, b.md')
  })
  it('leaves a description the agent or a prompt already set', async () => {
    const { S, t } = await setup({ description: 'Stop the redirect.' })
    S.noteManualEdit(t, 'src/a.ts')
    expect(t.description).toBe('Stop the redirect.')
  })
  it('lets the first prompt replace the manual-edit description', async () => {
    const { S, t } = await setup()
    S.noteManualEdit(t, 'src/a.ts')
    t.draft = 'Fix the login redirect'
    S.sendPrompt(t)
    expect(t).toMatchObject({ description: 'Fix the login redirect', manualEdit: undefined })
  })
})

describe('approving agent actions', () => {
  const pending = (id: string, key = 'Bash\n{"command":"make deploy"}') => ({ kind: 'approval' as const, id, toolName: 'Bash', input: { command: 'make deploy' }, key, state: 'pending' as const })
  async function withTask(over = {}) {
    const S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('t1', { status: 'awaiting-input', messages: [pending('a1')], ...over })] }]
    const task = S.projects.value[0].tasks[0]
    return { S, task, item: () => task.messages[0] as ReturnType<typeof pending> }
  }

  it('"allow once" answers yes without remembering, and lets the agent carry on', async () => {
    const { S, task, item } = await withTask()
    S.respondApproval(task, item(), 'once')
    expect(item().state).toBe('allowed')
    expect(task.status).toBe('running')
    expect(task.allowedActions).toBeUndefined()
    expect(answers).toEqual([['a1', { allow: true, remember: false }]])
  })
  it('"allow for this task" remembers the action and sends it with later prompts', async () => {
    const { S, task, item } = await withTask()
    S.respondApproval(task, item(), 'task')
    expect(item()).toMatchObject({ state: 'allowed', remembered: true })
    expect(task.allowedActions).toEqual(['Bash\n{"command":"make deploy"}'])
    expect(answers[0][1]).toEqual({ allow: true, remember: true })

    task.status = 'idle'; task.draft = 'again'
    S.sendPrompt(task)
    expect(sent.at(-1).allowRules).toEqual(['Bash\n{"command":"make deploy"}'])
  })
  it('does not store the same rule twice', async () => {
    const { S, task } = await withTask({ messages: [pending('a1'), pending('a2')] })
    S.respondApproval(task, task.messages[0] as any, 'task')
    S.respondApproval(task, task.messages[1] as any, 'task')
    expect(task.allowedActions).toHaveLength(1)
  })
  it('"deny" tells the agent no and remembers nothing', async () => {
    const { S, task, item } = await withTask()
    S.respondApproval(task, item(), 'deny')
    expect(item().state).toBe('denied')
    expect(task.allowedActions).toBeUndefined()
    expect(answers[0][1]).toMatchObject({ allow: false })
    expect(task.status).toBe('running') // the agent continues, having been told no
  })
  it('stays paused until every outstanding question is answered', async () => {
    const { S, task } = await withTask({ messages: [pending('a1'), pending('a2')] })
    S.respondApproval(task, task.messages[0] as any, 'once')
    expect(task.status).toBe('awaiting-input')
    S.respondApproval(task, task.messages[1] as any, 'once')
    expect(task.status).toBe('running')
  })
  it('ignores a second answer to the same question', async () => {
    const { S, task, item } = await withTask()
    S.respondApproval(task, item(), 'once')
    S.respondApproval(task, item(), 'deny')
    expect(answers).toHaveLength(1)
    expect(item().state).toBe('allowed')
  })
  it('marks the question cancelled if the run had already ended', async () => {
    const { S, task, item } = await withTask()
    answerFails = true
    S.respondApproval(task, item(), 'once')
    await vi.waitFor(() => expect(item().state).toBe('cancelled'))
  })
  it('treats a task waiting on a question as busy: no prompt, no archive', async () => {
    const { S, task } = await withTask()
    task.draft = 'hello'
    S.sendPrompt(task)
    expect(sent).toHaveLength(0)
    await S.requestArchive(task)
    expect(task.archived).toBeFalsy()
    expect(checks).toBe(0)
  })
})

describe('status polling schedule', () => {
  const GH = 'https://github.com/me/fork.git'
  const idle = { issues: 1, ciQueued: 0, ciRunning: 0, errors: {}, authenticated: true }
  const live = { ...idle, ciRunning: 1 }
  const MIN = 60_000
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  afterEach(() => vi.useRealTimers())

  async function start(reply: any = idle) {
    const S = await loadStore()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    statsReply = async () => reply
    S.addProject(GH)
    await advance(0)
    expect(statsRequests).toHaveLength(1) // checked as soon as the project was added
    return { S, id: S.projects.value[0].id, set: (r: any) => (statsReply = async () => r) }
  }

  it('checks rarely while CI is idle', async () => {
    await start()
    await advance(4.9 * MIN); expect(statsRequests).toHaveLength(1)
    await advance(0.2 * MIN); expect(statsRequests).toHaveLength(2) // after 5 minutes
    await advance(5 * MIN); expect(statsRequests).toHaveLength(3)
  })

  it('speeds up while a run is live and slows down again once it finishes', async () => {
    const { set } = await start()
    set(live)
    await advance(5 * MIN); expect(statsRequests).toHaveLength(2) // the slow check that notices the run
    await advance(30_000); expect(statsRequests).toHaveLength(3) // ...now every 30s
    await advance(30_000); expect(statsRequests).toHaveLength(4)
    set(idle)
    await advance(30_000); expect(statsRequests).toHaveLength(5) // sees it finished
    await advance(4 * MIN); expect(statsRequests).toHaveLength(5) // and is quiet again
    await advance(MIN); expect(statsRequests).toHaveLength(6)
  })

  it('checks immediately when the agent pushes, then often for two minutes, then rarely', async () => {
    const { S } = await start()
    S.projects.value[0].tasks.push(ready('push-task'))
    agentCb!({ taskId: 'push-task', event: { type: 'remote_updated' } })
    await advance(0); expect(statsRequests).toHaveLength(2) // right away, not in 5 minutes
    for (let i = 0; i < 8; i++) await advance(15_000) // every 15s through the burst
    expect(statsRequests).toHaveLength(2 + 8)
    await advance(5 * MIN) // the burst is over: back to the slow rate
    expect(statsRequests.length).toBeLessThan(2 + 8 + 2)
  })

  it('a push by the agent, however it was asked for, turns the button into Done', async () => {
    const { S } = await start()
    const task = ready('push-task')
    S.projects.value[0].tasks.push(task)
    expect(task.uploaded).toBeUndefined()
    agentCb!({ taskId: 'push-task', event: { type: 'remote_updated' } })
    expect(task.uploaded).toBe(true)
  })

  it('a push noticed after a newer prompt was sent does not bring Done back, but still checks CI', async () => {
    const { S } = await start()
    const task = ready('push-task')
    S.projects.value[0].tasks.push(task)
    agentCb!({ taskId: 'push-task', event: { type: 'remote_updated', superseded: true } })
    expect(task.uploaded).toBeUndefined()
    await advance(0); expect(statsRequests).toHaveLength(2)
  })

  it('ignores a push event for a task it does not know', async () => {
    await start()
    agentCb!({ taskId: 'no-such-task', event: { type: 'remote_updated' } })
    await advance(0); expect(statsRequests).toHaveLength(1)
  })

  it('does not poll projects it cannot fetch (not GitHub)', async () => {
    const S = await loadStore()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    S.addProject('file:///tmp/some/repo')
    await advance(10 * MIN)
    expect(statsRequests).toHaveLength(0)
  })

  it('never goes faster than the anonymous limit allows without a GitHub login', async () => {
    const { set } = await start()
    set({ ...live, authenticated: false })
    await advance(5 * MIN); expect(statsRequests).toHaveLength(2)
    await advance(MIN); expect(statsRequests).toHaveLength(2) // would be 30s for a logged-in user
    await advance(8 * MIN); expect(statsRequests).toHaveLength(2) // still within the 10 minute anonymous floor
    await advance(MIN); expect(statsRequests).toHaveLength(3) // every 10 minutes
  })

  it('does not fetch while the window is hidden, and refreshes the moment it is shown again', async () => {
    await start()
    doc.visibilityState = 'hidden'
    await advance(12 * MIN); expect(statsRequests).toHaveLength(1)
    doc.visibilityState = 'visible'
    visibilityHandler()
    await advance(0); expect(statsRequests).toHaveLength(2)
  })

  it('editing a project replaces its schedule instead of adding a second one', async () => {
    const { S, id } = await start()
    S.setUpstreamUrl(id, 'https://github.com/up/stream.git')
    await advance(0); expect(statsRequests).toHaveLength(3) // origin's, then origin's and upstream's
    await advance(5 * MIN); expect(statsRequests).toHaveLength(5) // one chain, not two
  })

  it('stops polling a project that was removed', async () => {
    const { S } = await start()
    S.projects.value = []
    await advance(20 * MIN)
    expect(statsRequests).toHaveLength(1)
  })
})

describe('usage meter and calibration', () => {
  const RESET = Math.floor(Date.now() / 1000) + 3 * 3600
  const rate = (u: number, resetsAt = RESET) => ({ type: 'quota', fiveHour: { utilization: u, resetsAt }, sevenDay: { utilization: 0.3, resetsAt: resetsAt + 86400 } })
  const result = (costUsd: number) => ({ type: 'result', ok: true, durationMs: 1, turns: 1, costUsd, totalCostUsd: costUsd, denials: [] })
  const send = (taskId: string, event: unknown) => agentCb!({ taskId, event })

  async function setup(ids = ['t1']) {
    const S = await loadStore()
    S.usage.value = (await import('../../src/model/usage')).emptyUsage()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: ids.map((id) => ready(id)) }]
    return S
  }
  /** One complete run of a task: start it, receive the meter reading, finish. */
  const run = (S: Awaited<ReturnType<typeof loadStore>>, id: string, cost: number, u: number) => {
    const t = S.projects.value[0].tasks.find((x) => x.id === id)!
    t.draft = 'go'; t.status = 'idle'
    S.sendPrompt(t)
    send(id, rate(u)); send(id, result(cost)); send(id, { type: 'process_exit', code: 0, stderr: '' })
  }

  it('asks again for one-model limits after a Claude run, only if the account has some, and takes nothing else', async () => {
    const S = await setup()
    usageProbes = []
    run(S, 't1', 1, 0.2)
    expect(usageProbes).toEqual([])

    const limit = { model: 'Fable', utilization: 0.5, resetsAt: RESET }
    S.usage.value.modelWeeks = [{ ...limit, at: 1 }]
    const before = usageReply
    usageReply = [{ type: 'quota', fiveHour: { utilization: 0.99, resetsAt: RESET }, modelWeeks: [{ ...limit, utilization: 0.6 }] }]
    run(S, 't1', 1, 0.3)
    await new Promise((r) => setTimeout(r, 0))
    usageReply = before
    expect(usageProbes).toEqual(['claude'])
    expect(S.usage.value.modelWeeks?.[0].utilization).toBe(0.6)
    expect(S.usage.value.fiveHour?.utilization).toBe(0.3)
  })

  it('shows the latest 5-hour and 7-day readings', async () => {
    const S = await setup()
    send('t1', rate(0.62))
    expect(S.usage.value.fiveHour).toMatchObject({ utilization: 0.62, resetsAt: RESET })
    expect(S.usage.value.sevenDay).toMatchObject({ utilization: 0.3 })
  })

  it('takes the reading even when it arrives for a task that no longer exists', async () => {
    const S = await setup()
    send('ghost-task', rate(0.5))
    expect(S.usage.value.fiveHour?.utilization).toBe(0.5)
  })

  it('learns points-per-dollar from successive runs, and then estimates a task’s share', async () => {
    const S = await setup()
    run(S, 't1', 0.5, 0.40)                 // baseline
    for (const u of [0.44, 0.48, 0.52]) run(S, 't1', 0.5, u) // each moves the meter 4 points for $0.50
    const { pointsPerDollar, estimatePoints } = await import('../../src/model/usage')
    expect(S.usage.value.calibration.points).toBeCloseTo(12)
    expect(S.usage.value.calibration.costUsd).toBeCloseTo(1.5)
    expect(pointsPerDollar(S.usage.value)).toBeCloseTo(8)   // 8 points per dollar
    expect(estimatePoints(2.0, S.usage.value)).toBeCloseTo(16) // a task that cost $2 used ~16% of a window
  })

  it('does not learn from runs that overlapped', async () => {
    const S = await setup(['t1', 't2'])
    run(S, 't1', 0.5, 0.40)
    const a = S.projects.value[0].tasks[0], b = S.projects.value[0].tasks[1]
    a.draft = 'x'; a.status = 'idle'; S.sendPrompt(a)
    b.draft = 'y'; b.status = 'idle'; S.sendPrompt(b)       // both running at once
    send('t1', rate(0.60)); send('t1', result(0.5)); send('t1', { type: 'process_exit', code: 0, stderr: '' })
    send('t2', rate(0.62)); send('t2', result(0.5)); send('t2', { type: 'process_exit', code: 0, stderr: '' })
    expect(S.usage.value.calibration).toEqual({ costUsd: 0, points: 0 })
  })

  it('does not learn across a window reset', async () => {
    const S = await setup()
    run(S, 't1', 0.5, 0.90)
    const t = S.projects.value[0].tasks[0]
    t.draft = 'x'; t.status = 'idle'; S.sendPrompt(t)
    send('t1', rate(0.03, RESET + 5 * 3600)); send('t1', result(0.5)); send('t1', { type: 'process_exit', code: 0, stderr: '' })
    expect(S.usage.value.calibration).toEqual({ costUsd: 0, points: 0 })
  })

  it('saves the readings and the calibration, and restores them', async () => {
    const S = await setup()
    run(S, 't1', 0.5, 0.40); run(S, 't1', 0.5, 0.50)
    const { serialize, deserialize } = await import('../../src/model/persist')
    const back = deserialize(serialize(S.projects.value, undefined, S.usage.value)).usage
    expect(back.fiveHour?.utilization).toBe(0.5)
    expect(back.calibration.points).toBeCloseTo(10)
  })
})

describe('setting up a new checkout (install and dev-server port)', () => {
  const ok = (over = {}) => ({ install: { command: 'npm ci', ok: true }, log: ['added 5 packages'], restored: [], hidden: [], ...over })
  const web = (port: number) => ok({ webApp: { framework: 'Vite', scripts: ['dev'] }, devPort: port })
  const flush = () => new Promise((r) => setTimeout(r, 0))

  async function withProjects(n = 1) {
    const S = await loadStore()
    S.projects.value = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, gitUrl: `u${i}`, tasks: [] }))
    return S
  }
  const task = (S: Awaited<ReturnType<typeof loadStore>>, p = 0, i = 0) => S.projects.value[p].tasks[i]

  it('goes clone, then ready while the install runs alongside, then fully ready', async () => {
    const S = await withProjects()
    let finish!: (r: any) => void
    setupImpl = () => new Promise((r) => (finish = r))
    S.addTask('p0')
    expect(task(S).checkout?.state).toBe('cloning')
    await flush()
    expect(task(S).checkout).toMatchObject({ state: 'ready', path: expect.stringContaining('/c/'), installing: { log: [] } })
    expect(task(S).status).toBe('idle')
    finish(ok()); await flush()
    expect(task(S).checkout).toEqual({ state: 'ready', path: expect.any(String) })
    expect(task(S).status).toBe('idle')
    expect(task(S).setup).toMatchObject({ command: 'npm ci', error: undefined, log: ['added 5 packages'] })
  })

  it('shows install output while setting up, keeping only the most recent lines', async () => {
    const S = await withProjects()
    setupImpl = () => new Promise(() => {}) // never finishes
    S.addTask('p0'); await flush()
    const id = task(S).id
    for (let i = 1; i <= 250; i++) progressCb!({ taskId: id, line: `line ${i}` })
    const log = (task(S).checkout as { installing: { log: string[] } }).installing.log
    expect(log).toHaveLength(200)
    expect(log[0]).toBe('line 51'); expect(log.at(-1)).toBe('line 250')
  })

  describe('speeding up npm installation', () => {
    /** The flag a new task's setup was asked with, given the central setting and (optionally) the project's own. */
    const fastFor = async (central: boolean, project?: boolean) => {
      const S = await withProjects()
      const settings = await import('../../src/model/settings') // the same instance the store uses: withProjects loaded it
      settings.fastInstall.value = central
      if (project !== undefined) S.projects.value[0].fastInstall = project
      setupImpl = async () => web(5400)
      S.addTask('p0'); await flush()
      return setupCalls.at(-1)!.fastInstall
    }
    it('is on by default', async () => {
      await withProjects()
      const settings = await import('../../src/model/settings')
      expect(settings.fastInstall.value).toBe(true)
      expect(settings.fastInstallFor(undefined)).toBe(true)
      expect(settings.fastInstallFor({})).toBe(true)
    })
    it('asks for it when setting a task up, following the central setting', async () => {
      expect(await fastFor(true)).toBe(true)
      expect(await fastFor(false)).toBe(false)
    })
    it('lets a project override the central setting either way', async () => {
      expect(await fastFor(false, true)).toBe(true)
      expect(await fastFor(true, false)).toBe(false)
    })
  })

  it('gives a web app its dev-server port and passes it with every prompt', async () => {
    const S = await withProjects()
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    expect(task(S).devPort).toBe(5400)
    expect(task(S).setup?.framework).toBe('Vite')
    task(S).draft = 'start the server'; S.sendPrompt(task(S))
    expect(sent.at(-1).devPort).toBe(5400)
  })

  it('sends no port for a project that is not a web app', async () => {
    const S = await withProjects()
    S.addTask('p0'); await flush()
    expect(task(S).devPort).toBeUndefined()
    task(S).draft = 'hi'; S.sendPrompt(task(S))
    expect(sent.at(-1).devPort).toBeUndefined()
  })

  it('tells the backend every port already in use, across all projects and including archived tasks', async () => {
    const S = await withProjects(2)
    S.projects.value[0].tasks.push(ready('old', { devPort: 5400 }))
    S.projects.value[0].tasks.push(ready('archived', { devPort: 5401, archived: true }))
    S.projects.value[1].tasks.push(ready('other-project', { devPort: 5402 }))
    setupImpl = async () => web(5403)
    S.addTask('p1'); await flush()
    expect(setupCalls[0].taken.sort()).toEqual([5400, 5401, 5402])
    expect(S.projects.value[1].tasks.at(-1)!.devPort).toBe(5403)
  })

  it('keeps ports unique when several tasks are created at once', async () => {
    const S = await withProjects(2)
    let next = 5400
    setupImpl = async (_id, _cwd, taken) => { await flush(); let p = next++; while (taken.includes(p)) p = next++; return web(p) }
    S.addTask('p0'); S.addTask('p1'); S.addTask('p0'); await flush(); await flush()
    const ports = S.projects.value.flatMap((p) => p.tasks.map((t) => t.devPort))
    expect(new Set(ports).size).toBe(3)
  })

  it('lets the task be used even if the install failed, and says why', async () => {
    const S = await withProjects()
    setupImpl = async () => ok({ install: { command: 'npm ci', ok: false, error: 'npm ci failed (exit code 1)' }, log: ['npm error 404'] })
    S.addTask('p0'); await flush()
    expect(task(S).checkout?.state).toBe('ready')
    expect(task(S).status).toBe('idle')
    expect(task(S).setup).toMatchObject({ command: 'npm ci', error: 'npm ci failed (exit code 1)', log: ['npm error 404'] })
  })

  it('records when no port could be assigned', async () => {
    const S = await withProjects()
    setupImpl = async () => ok({ webApp: { framework: 'Vite', scripts: ['dev'] }, portError: 'No free dev-server port left' })
    S.addTask('p0'); await flush()
    expect(task(S).devPort).toBeUndefined()
    expect(task(S).setup?.portError).toMatch(/No free/)
  })

  it('treats a setup call that itself fails as a failed setup, not a failed checkout', async () => {
    const S = await withProjects()
    setupImpl = async () => { throw new Error('backend unreachable') }
    S.addTask('p0'); await flush()
    expect(task(S).checkout?.state).toBe('ready')
    expect(task(S).setup?.error).toBe('backend unreachable')
  })

  it('still reports a clone failure as a failed checkout, and never sets up', async () => {
    const S = await withProjects()
    cloneImpl = async () => { throw new Error('fatal: not found') }
    S.addTask('p0'); await flush()
    expect(task(S).checkout).toMatchObject({ state: 'error', error: 'fatal: not found' })
    expect(setupCalls).toHaveLength(0)
  })

  it('keeps the send button locked while cloning', async () => {
    const S = await withProjects()
    cloneImpl = () => new Promise(() => {})
    S.addTask('p0'); await flush()
    task(S).draft = 'too early'; S.sendPrompt(task(S))
    expect(sent).toHaveLength(0)
  })

  it('lets a message be sent while installing, and tells the agent the install is running', async () => {
    const S = await withProjects()
    setupImpl = () => new Promise(() => {})
    S.addTask('p0'); await flush()
    task(S).type = 'prompt'; task(S).draft = 'hello'; S.sendPrompt(task(S))
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toMatch(/^hello[\s\S]*Note from the app:[\s\S]*install/)
  })

  describe('while a long install runs alongside the user’s work', () => {
    const start = async (S: Awaited<ReturnType<typeof loadStore>>) => {
      let finish!: (r: any) => void, fail!: (e: Error) => void
      setupImpl = () => new Promise((res, rej) => { finish = res; fail = rej })
      S.addTask('p0'); await flush()
      return { finish: (r: any) => finish(r), fail: (e: Error) => fail(e) }
    }
    const say = (S: Awaited<ReturnType<typeof loadStore>>, text: string) => { task(S).type = 'prompt'; task(S).draft = text; S.sendPrompt(task(S)) }
    const endRun = (id: string) => agentCb!({ taskId: id, event: { type: 'process_exit', code: 0, stderr: '' } })

    it('keeps a run going when the install finishes in the middle of it', async () => {
      const S = await withProjects()
      const install = await start(S)
      say(S, 'go')
      expect(task(S).status).toBe('running')
      install.finish(ok()); await flush()
      expect(task(S).status).toBe('running') // the install's end does not claim the task is idle
      expect(task(S).checkout).toEqual({ state: 'ready', path: expect.any(String) })
      expect(task(S).setup).toMatchObject({ command: 'npm ci', log: ['added 5 packages'] })
      endRun(task(S).id)
      expect(task(S).status).not.toBe('running')
    })

    it('stops telling the agent the install is running once it has finished', async () => {
      const S = await withProjects()
      const install = await start(S)
      say(S, 'first')
      endRun(task(S).id)
      install.finish(ok()); await flush()
      say(S, 'second')
      expect(sent).toHaveLength(2)
      expect(sent[0].prompt).toContain('Note from the app')
      expect(sent[1].prompt).toBe('second')
    })

    it('tells the agent on every message sent while it is still running, and not in the transcript', async () => {
      const S = await withProjects()
      await start(S)
      say(S, 'one'); endRun(task(S).id)
      say(S, 'two')
      expect(sent.map((s) => s.prompt.includes('Note from the app'))).toEqual([true, true])
      expect(task(S).messages.filter((m) => m.kind === 'user').map((m: any) => m.text)).toEqual(['one', 'two'])
    })

    it('records an install that fails mid-run without disturbing the run', async () => {
      const S = await withProjects()
      const install = await start(S)
      say(S, 'go')
      install.finish(ok({ install: { command: 'npm ci', ok: false, error: 'npm ci failed (exit code 1)' }, log: ['npm error 404'] })); await flush()
      expect(task(S).status).toBe('running')
      expect(task(S).checkout).toEqual({ state: 'ready', path: expect.any(String) })
      expect(task(S).setup).toMatchObject({ error: 'npm ci failed (exit code 1)', log: ['npm error 404'] })
    })

    it('records a setup call that rejects mid-run, and still ends the "installing" state', async () => {
      const S = await withProjects()
      const install = await start(S)
      say(S, 'go')
      install.fail(new Error('backend went away')); await flush()
      expect(task(S).checkout).toEqual({ state: 'ready', path: expect.any(String) })
      expect(task(S).setup?.error).toBe('backend went away')
    })

    it('does not start a dev server for a task archived while it installed', async () => {
      const S = await withProjects()
      S.projects.value[0].devCommand = 'npm run dev'
      const install = await start(S)
      task(S).messages.push({ kind: 'user', text: 'hi' }) // has history, so archiving keeps it
      await S.requestArchive(task(S)); await flush()
      expect(task(S).archived).toBe(true)
      install.finish(web(5400)); await flush()
      expect(devStarts).toEqual([])
      expect(task(S).checkout).toEqual({ state: 'ready', path: expect.any(String) }) // no longer "installing"
    })

    it('ignores the end of an install for a blank task that was deleted by archiving it', async () => {
      const S = await withProjects()
      S.projects.value[0].devCommand = 'npm run dev'
      const install = await start(S)
      const detached = task(S)
      await S.requestArchive(detached); await flush()
      expect(S.projects.value[0].tasks).toHaveLength(0)
      install.finish(web(5400)); await flush()
      expect(devStarts).toEqual([])
      expect(detached.devPort).toBeUndefined()
    })

    it('does not keep an install’s output forever: it holds at most the latest 200 lines even over a very long install', async () => {
      const S = await withProjects()
      await start(S)
      const id = task(S).id
      for (let i = 0; i < 5000; i++) progressCb!({ taskId: id, line: `l${i}` })
      expect((task(S).checkout as any).installing.log).toHaveLength(200)
    })

    it('does not mix one task’s install output into another’s', async () => {
      const S = await withProjects()
      await start(S); S.addTask('p0'); await flush()
      progressCb!({ taskId: task(S, 0, 0).id, line: 'for the first' })
      expect((task(S, 0, 0).checkout as any).installing.log).toEqual(['for the first'])
      expect((task(S, 0, 1).checkout as any).installing.log).toEqual([])
    })
  })
})

describe('starting a project’s dev server', () => {
  const web = (port: number) => ({ install: { command: 'npm ci', ok: true }, log: [], restored: [], hidden: [], webApp: { framework: 'Vite', scripts: ['dev'] }, devPort: port, devCommands: ['npm run dev'] })
  const flush = () => new Promise((r) => setTimeout(r, 0))
  const devEvent = (S: Awaited<ReturnType<typeof loadStore>>, taskId: string, event: object) => agentCb!({ taskId, event: { type: 'dev_server', ...event } })

  async function withProject(devCommand?: string) {
    const S = await loadStore()
    S.projects.value = [{ id: 'p0', name: 'P0', gitUrl: 'u0', devCommand, tasks: [] }]
    return S
  }
  const tasks = (S: Awaited<ReturnType<typeof loadStore>>) => S.projects.value[0].tasks

  it('asks once for the command instead of starting anything when the project has none yet', async () => {
    const S = await withProject()
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    expect(tasks(S)[0].awaitingDevCommand).toBe(true)
    expect(tasks(S)[0].setup?.devCommands).toEqual(['npm run dev'])
    expect(devStarts).toEqual([])
  })

  it('remembers the answer for the project and starts every task that was waiting, each on its own port', async () => {
    const S = await withProject()
    let port = 5400
    setupImpl = async () => web(port++)
    S.addTask('p0'); await flush(); S.addTask('p0'); await flush()
    S.setDevCommand(S.projects.value[0], '  npm run dev  ')
    expect(S.projects.value[0].devCommand).toBe('npm run dev')
    expect(devStarts.map((s) => [s.taskId, s.port, s.command, s.cwd.startsWith('/c/')])).toEqual([
      [tasks(S)[0].id, 5400, 'npm run dev', true],
      [tasks(S)[1].id, 5401, 'npm run dev', true],
    ])
    expect(tasks(S).map((t) => t.awaitingDevCommand)).toEqual([undefined, undefined])
    expect(tasks(S)[0].devServer?.status).toBe('starting')
  })

  it('starts a later task straight away, without asking again', async () => {
    const S = await withProject('npm run dev')
    setupImpl = async () => web(5405)
    S.addTask('p0'); await flush()
    expect(tasks(S)[0].awaitingDevCommand).toBeUndefined()
    expect(devStarts).toMatchObject([{ port: 5405, command: 'npm run dev' }])
  })

  it('respects "don’t start one": no server and no more questions, but Start asks again', async () => {
    const S = await withProject()
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    S.setDevCommand(S.projects.value[0], '')
    expect(devStarts).toEqual([])
    setupImpl = async () => web(5401)
    S.addTask('p0'); await flush()
    expect(tasks(S)[1].awaitingDevCommand).toBeUndefined()
    expect(devStarts).toEqual([])
    S.startDevServer(tasks(S)[1])
    expect(tasks(S)[1].awaitingDevCommand).toBe(true)
  })

  it('does not start anything for a project that is not a web app', async () => {
    const S = await withProject()
    S.addTask('p0'); await flush()
    expect(tasks(S)[0].awaitingDevCommand).toBeUndefined()
    expect(devStarts).toEqual([])
  })

  it('follows what the host reports, and Start/Stop only act when they make sense', async () => {
    const S = await withProject('npm run dev')
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    const t = tasks(S)[0]
    S.startDevServer(t); expect(devStarts).toHaveLength(1) // already starting: not started twice
    devEvent(S, t.id, { status: 'running', log: ['ready'] })
    expect(t.devServer).toMatchObject({ status: 'running', log: ['ready'] })
    S.stopDevServer(t); expect(devStops).toEqual([t.id])
    devEvent(S, t.id, { status: 'stopped', code: null, log: [] })
    S.stopDevServer(t); expect(devStops).toHaveLength(1) // nothing running to stop
    S.startDevServer(t); expect(devStarts).toHaveLength(2)
    devEvent(S, t.id, { status: 'failed', code: 3, log: ['boom'] })
    expect(t.devServer).toMatchObject({ status: 'failed', code: 3, log: ['boom'] })
  })

  it('shows a failure to start as a failed server with the reason', async () => {
    const S = await withProject('npm run dev')
    setupImpl = async () => web(5400)
    devStartFails = 'Checkout not found'
    S.addTask('p0'); await flush()
    expect(tasks(S)[0].devServer).toMatchObject({ status: 'failed', log: ['Checkout not found'] })
  })

  it('stops the dev server when its task is archived', async () => {
    const S = await withProject('npm run dev')
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    devEvent(S, tasks(S)[0].id, { status: 'running', log: [] })
    const task = tasks(S)[0]
    task.messages.push({ kind: 'user', text: 'hi' }) // a blank session would be deleted outright
    await S.requestArchive(task)
    expect(devStops).toEqual([task.id])
  })

  it('believes the host about which servers are running when the connection is re-established', async () => {
    const S = await withProject('npm run dev')
    setupImpl = async () => web(5400)
    S.addTask('p0'); await flush()
    const t = tasks(S)[0]
    S.syncAgents([], [t.id]); expect(t.devServer?.status).toBe('running') // still running after a page reload
    S.syncAgents([], []); expect(t.devServer?.status).toBe('stopped')      // the backend restarted
  })

  it('applies the host’s list of running servers even if it arrived before the saved state was loaded', async () => {
    const S = await withProject('npm run dev')
    S.projects.value = []
    S.syncAgents([], ['t-late']) // the hello came first: there were no tasks to apply it to
    savedState = serialize([{ id: 'p0', name: 'P0', gitUrl: 'u0', tasks: [makeTask({ id: 't-late', status: 'idle' })] }], undefined)
    await S.init()
    expect(S.projects.value[0].tasks[0].devServer?.status).toBe('running')
  })
})

describe('losing contact with the agents', () => {
  let S: Awaited<ReturnType<typeof loadStore>>
  const task = (id: string) => S.projects.value[0].tasks.find((t) => t.id === id)!
  beforeEach(async () => {
    S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [
      ready('alive', { status: 'running' }),
      ready('lost', { status: 'running', sessionStarted: false, messages: [{ kind: 'tool', id: 't', name: 'Bash', input: {}, status: 'running' }] }),
      ready('idle'),
    ] }]
  })

  it('marks a task that looks busy but has no agent as failed, and resumable', () => {
    S.syncAgents(['alive'])
    expect(task('lost').status).toBe('error')
    expect(task('lost').sessionStarted).toBe(true)
    expect(task('lost').messages.some((m) => m.kind === 'error' && /connection .* dropped/.test(m.text))).toBe(true)
    expect(task('lost').messages.find((m) => m.kind === 'tool')).toMatchObject({ status: 'error' })
  })
  it('does not touch a task that is still cloning or setting up, or whose prompt has only just been sent', () => {
    S.projects.value[0].tasks.push(makeTask({ id: 'cloning', status: 'running', checkout: { state: 'cloning', percent: 5, log: [] } }))
    S.syncAgents(['alive'])
    expect(task('cloning').status).toBe('running')
  })
  it('waits for a prompt that is still on its way to the host before judging it', async () => {
    S.projects.value[0].tasks.push(ready('fresh', { status: 'idle', draft: 'do it' }))
    S.sendPrompt(task('fresh'))
    expect(task('fresh').status).toBe('running')
    S.syncAgents([])
    expect(task('fresh').status).toBe('running') // the host has not acknowledged it yet
    await new Promise((r) => setTimeout(r, 5))
    S.syncAgents([])
    expect(task('fresh').status).toBe('error') // acknowledged, yet no agent is running
  })
  it('offers to resend the last prompt of an interrupted run, and resends it without using the draft', () => {
    S.projects.value[0].tasks.push(ready('cut', { status: 'running', messages: [{ kind: 'user', text: 'first' }, { kind: 'user', text: 'do the thing' }], draft: 'typing…' }))
    S.syncAgents(['alive'])
    const t = task('cut')
    expect(canResend(t)).toBe(true)
    S.resendLastPrompt(t)
    expect(sent.at(-1)).toMatchObject({ taskId: 'cut', prompt: 'do the thing', resume: true })
    expect(t.draft).toBe('typing…')
    expect(t.messages.filter((m) => m.kind === 'user').map((m) => m.text)).toEqual(['first', 'do the thing', 'do the thing'])
    expect(canResend(t)).toBe(false) // running again
  })
  it('resends the images of an interrupted prompt along with its text', () => {
    S.projects.value[0].tasks.push(ready('cutimg', { status: 'running', messages: [{ kind: 'user', text: 'look', images: ['.tuska-attachments/a.png'] }] }))
    S.syncAgents(['alive'])
    S.resendLastPrompt(task('cutimg'))
    expect(sent.at(-1)).toMatchObject({ taskId: 'cutimg', prompt: 'look', images: ['.tuska-attachments/a.png'] })
    expect(task('cutimg').messages.at(-1)).toMatchObject({ kind: 'user', images: ['.tuska-attachments/a.png'] })
  })
  it('does not offer to resend after an ordinary failure', () => {
    const t = ready('plain', { status: 'error', messages: [{ kind: 'user', text: 'x' }, { kind: 'error', text: 'boom' }] })
    expect(canResend(t)).toBe(false)
  })
  it('leaves tasks whose agent is still running, and tasks that are not busy', () => {
    S.syncAgents(['alive'])
    expect(task('alive').status).toBe('running')
    expect(task('idle').status).toBe('awaiting-input')
  })
})

describe('choosing a ticket to fix', () => {
  let S: Awaited<ReturnType<typeof loadStore>>
  const issue = { id: '7', key: '#7', title: 'Crash on save', url: 'https://github.com/o/r/issues/7', state: 'open' as const, labels: [], updatedAt: '2026-01-01T00:00:00Z' }
  beforeEach(async () => {
    S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [makeTask({ id: 't', status: 'idle' }), makeTask({ id: 'f', status: 'idle' })] }]
  })
  it('opens the issue browser for a fix-ticket task only', () => {
    const [t, f] = S.projects.value[0].tasks
    S.chooseType(t, 'fix-issue')
    S.chooseType(f, 'prompt')
    expect(t.pickingIssue).toBe(true)
    expect(f.pickingIssue).toBeFalsy()
  })
  it('puts the picked ticket in the prompt box without sending it', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-issue')
    S.pickIssue(t, issue)
    expect(t.pickingIssue).toBeFalsy()
    expect(t.draft).toBe('Please fix the following issue: #7 Crash on save\nhttps://github.com/o/r/issues/7\n')
    expect(sent).toEqual([])
  })
  it('opens the pull request browser for a review task, and picking one fills the prompt box with its name and the review instructions', async () => {
    const { DEFAULT_REVIEW_PROMPT, REVIEW_COMMENTS_FORMAT } = await import('../../src/model/taskTypes')
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'review-pr')
    expect(t.pickingPullRequest).toBe(true)
    expect(t.pickingIssue).toBeFalsy()
    S.pickPullRequest(t, { id: '5', key: '#5', title: 'Add caching', url: 'https://github.com/o/r/pull/5', state: 'open', draft: false, author: 'ann', assignees: [], assignedToMe: false, updatedAt: '', labels: [] })
    expect(t.pickingPullRequest).toBeFalsy()
    expect(t.draft).toBe(`Please review the following pull request: #5 Add caching (by ann)\nhttps://github.com/o/r/pull/5\n\n${DEFAULT_REVIEW_PROMPT}\n\n${REVIEW_COMMENTS_FORMAT}\n`)
    expect(t.pullRequest).toEqual({ url: 'https://github.com/o/r/pull/5', key: '#5', title: 'Add caching' })
    expect(sent).toEqual([])
  })
  it('uses the user\'s own review wording when set, and cancelling the pull request browser returns to type selection', async () => {
    const settings = await import('../../src/model/settings')
    settings.reviewPrompt.value.text = '  Only check the tests.  '
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'review-pr')
    S.pickPullRequest(t, { id: '5', key: '#5', title: 'T', url: 'https://github.com/o/r/pull/5', state: 'open', draft: false, assignees: [], assignedToMe: false, updatedAt: '', labels: [] })
    expect(t.draft).toBe('Please review the following pull request: #5 T\nhttps://github.com/o/r/pull/5\n\nOnly check the tests.\n\n' + (await import('../../src/model/taskTypes')).REVIEW_COMMENTS_FORMAT + '\n')
    settings.reviewPrompt.value.text = ''
    S.chooseType(t, 'review-pr')
    S.cancelPicker(t)
    expect(t.pickingPullRequest).toBeFalsy()
    expect(t.type).toBeUndefined()
    expect(t.draft).toBe('')
  })
  describe('filing the agent\'s review as a draft', () => {
    const comments = [{ path: 'a.ts', line: 3, side: 'RIGHT' as const, body: 'Why?' }, { path: 'b.ts', line: 9, side: 'LEFT' as const, body: 'Keep it.' }]
    const reviewTask = () => {
      const t = S.projects.value[0].tasks[0]
      t.pullRequest = { url: 'https://github.com/o/r/pull/5', key: '#5', title: 'T' }
      t.reviewDraft = { summary: 'Fine.', comments: comments.map((c) => ({ ...c })) }
      return t
    }
    it('sends the summary and the comments for the task\'s pull request, and remembers the result', async () => {
      const t = reviewTask()
      await S.fileReviewDraft(t)
      expect(drafts).toEqual([{ url: 'https://github.com/o/r/pull/5', summary: 'Fine.', comments }])
      expect(t.reviewDraft).toMatchObject({ state: 'filed', result: { pageUrl: 'https://github.com/o/r/pull/5/files' } })
    })
    it('leaves out comments the user removed, and cannot change the list once filed', async () => {
      const t = reviewTask()
      S.removeReviewComment(t, 0)
      await S.fileReviewDraft(t)
      expect(drafts[0].comments).toEqual([comments[1]])
      S.removeReviewComment(t, 0)
      expect(t.reviewDraft!.comments).toHaveLength(1) // already filed: the list no longer changes
    })
    it('keeps the comments and says why when GitHub refuses, so it can be tried again', async () => {
      const t = reviewTask()
      draftReply = new Error('You already have a pending review')
      await S.fileReviewDraft(t)
      expect(t.reviewDraft).toMatchObject({ error: 'You already have a pending review' })
      expect(t.reviewDraft!.state).toBeUndefined()
      expect(t.reviewDraft!.comments).toHaveLength(2)
      draftReply = { pageUrl: 'https://github.com/o/r/pull/5/files', placed: 2, unplaced: 0 }
      await S.fileReviewDraft(t)
      expect(t.reviewDraft).toMatchObject({ state: 'filed' })
      expect(t.reviewDraft!.error).toBeUndefined()
    })
    it('does nothing without a pull request, without a draft, or with nothing in it', async () => {
      const t = S.projects.value[0].tasks[0]
      await S.fileReviewDraft(t)
      t.reviewDraft = { comments: [] }
      t.pullRequest = { url: 'https://github.com/o/r/pull/5', key: '#5', title: 'T' }
      await S.fileReviewDraft(t)
      t.pullRequest = undefined
      t.reviewDraft = { summary: 's', comments }
      await S.fileReviewDraft(t)
      expect(drafts).toEqual([])
    })
    it('does not file twice while a request is in flight, and ignores an answer for a draft that was replaced', async () => {
      const t = reviewTask()
      const first = S.fileReviewDraft(t)
      await S.fileReviewDraft(t)
      expect(drafts).toHaveLength(1)
      t.reviewDraft = { summary: 'new', comments: [] }
      await first
      expect(t.reviewDraft.state).toBeUndefined()
    })
    it('forgets an earlier draft when another pull request is picked', () => {
      const t = reviewTask()
      S.pickPullRequest(t, { id: '6', key: '#6', title: 'Other', url: 'https://github.com/o/r/pull/6', state: 'open', draft: false, assignees: [], assignedToMe: false, updatedAt: '', labels: [] })
      expect(t.reviewDraft).toBeUndefined()
      expect(t.pullRequest?.key).toBe('#6')
    })
  })
  it('returns to type selection when the browser is cancelled', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-issue')
    S.cancelPicker(t)
    expect(t.pickingIssue).toBeFalsy()
    expect(t.type).toBeUndefined()
    expect(t.draft).toBe('')
  })
  it('opens the CI browser for a fix-CI task, and cancelling it returns to type selection', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-ci')
    expect(t.pickingCiRun).toBe(true)
    expect(t.pickingIssue).toBeFalsy()
    S.cancelPicker(t)
    expect(t.pickingCiRun).toBeFalsy()
    expect(t.type).toBeUndefined()
  })
  it('names a picked run that has no title, branch or commit by workflow and link alone', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-ci')
    S.pickCiRuns(t, [{ id: '1', name: 'Tests', url: 'https://x/1', state: 'failed', createdAt: '' }])
    expect(t.pickingCiRun).toBeFalsy()
    expect(t.draft).toMatch(/Failing run or log: "Tests"\nhttps:\/\/x\/1\n$/)
    expect(sent).toEqual([])
  })
  it('lists several picked runs, each with its link, in the order given', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-ci')
    S.pickCiRuns(t, [
      { id: '1', name: 'Tests', title: 'Break it', branch: 'main', sha: 'abcdef1234', url: 'https://x/1', state: 'failed', createdAt: '' },
      { id: '2', name: 'Lint', url: 'https://x/2', state: 'cancelled', createdAt: '' },
    ])
    expect(t.pickingCiRun).toBeFalsy()
    expect(t.draft).toMatch(/Failing run or log: there are 2, so please fix all of them\.\n\n- "Tests" on branch main at commit abcdef1: Break it\n  https:\/\/x\/1\n- "Lint"\n  https:\/\/x\/2\n$/)
    expect(sent).toEqual([])
  })
  it('stays in the CI browser when no run is picked', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-ci')
    const draft = t.draft
    S.pickCiRuns(t, [])
    expect(t.pickingCiRun).toBe(true)
    expect(t.draft).toBe(draft)
  })
  it('starts a free text task from text typed into the picker', () => {
    const t = S.projects.value[0].tasks[0]
    S.startFreeText(t, 'hi')
    expect(t.type).toBe('prompt')
    expect(t.draft).toBe('hi')
  })
  it('returns to type selection when the prompt of an unsent task is emptied', () => {
    const t = S.projects.value[0].tasks[0]
    for (const type of ['prompt', 'fix-ci', 'fix-issue'] as const) {
      S.chooseType(t, type)
      S.emptiedPrompt(t)
      expect(t.type).toBeUndefined()
      expect(t.pickingIssue).toBeFalsy()
      expect(t.pickingCiRun).toBeFalsy()
      expect(t.draft).toBe('')
    }
    S.emptiedPrompt(t) // already there
    expect(t.type).toBeUndefined()
  })
  it('keeps the type when the prompt is emptied after something was sent or queued', () => {
    const t = S.projects.value[0].tasks[0]
    S.chooseType(t, 'fix-ci')
    t.messages.push({ kind: 'user', text: 'go' })
    S.emptiedPrompt(t)
    expect(t.type).toBe('fix-ci')
    t.messages = []
    t.queued = [{ id: 'q', text: 'later' }]
    S.emptiedPrompt(t)
    expect(t.type).toBe('fix-ci')
  })
})

describe('the project’s upstream and new checkouts', () => {
  it('is handed to the backend when a task’s checkout is made', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/fork.git', 'https://github.com/up/stream.git')
    S.addTask(S.projects.value[0].id)
    await vi.waitFor(() => expect(cloneCalls).toHaveLength(1))
    expect(cloneCalls[0]).toEqual(['https://github.com/me/fork.git', 'https://github.com/up/stream.git'])
  })
  it('is "none" (not unknown) for a project without one', async () => {
    const S = await loadStore()
    S.addProject('https://github.com/me/solo.git')
    S.addTask(S.projects.value[0].id)
    await vi.waitFor(() => expect(cloneCalls).toHaveLength(1))
    expect(cloneCalls[0]).toEqual(['https://github.com/me/solo.git', ''])
  })
})

describe('waiting for a task’s work to be merged', () => {
  it('refreshes the planet with the project’s upstream, then judges against the target branch after fetching from the planet', async () => {
    const S = await loadStore()
    const t = ready('m', { uploaded: true })
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', upstreamUrl: 'up', doneWhen: 'merged', gitTarget: 'upstream/main', tasks: [t] } as any]
    repoState = { uncommitted: 0, unpushed: 0, stashes: 0, head: 'abc1234def', merged: false } as typeof repoState
    S.markDone(t)
    await vi.waitFor(() => expect(t.finish?.note).toMatch(/waiting for abc1234 to be merged/))
    expect(planetRefreshes).toEqual([['u', 1]])
    expect(planetUpstreams).toEqual(['up'])
    expect(repoStateCalls.at(-1)).toEqual(['/c/m', 'upstream/main', true]) // the merged verdict is read after fetching from the planet
    expect(t.archived).toBeFalsy()
  })
  it('archives once the checkout reports the work merged', async () => {
    const S = await loadStore()
    const t = ready('m2', { uploaded: true, messages: [{ kind: 'user', text: 'hi' } as any] }) // a blank task would be dropped, not archived
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', upstreamUrl: 'up', doneWhen: 'merged', tasks: [t] } as any]
    repoState = { uncommitted: 0, unpushed: 0, stashes: 0, head: 'abc1234def', merged: true } as typeof repoState
    S.markDone(t)
    await vi.waitFor(() => expect(t.archived).toBe(true))
  })
})

describe('auto-fetching the shared history', () => {
  let S: Awaited<ReturnType<typeof loadStore>>
  let settings: typeof import('../../src/model/settings')
  beforeEach(async () => {
    S = await loadStore()
    settings = await import('../../src/model/settings')
    settings.autoFetchMinutes.value = 10
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('a'), ready('b', { archived: true }), makeTask({ id: 'c', status: 'idle' })] }]
  })

  it('tells the backend each project’s upstream, so the planet and the checkouts follow it', async () => {
    S.projects.value = [
      { id: 'p', name: 'P', gitUrl: 'u', upstreamUrl: 'up', tasks: [ready('a')] },
      { id: 'q', name: 'Q', gitUrl: 'v', tasks: [ready('b')] },
    ]
    await S.refreshPlanets()
    expect(planetRefreshes).toEqual([['u', 10], ['v', 10]])
    expect(planetUpstreams).toEqual(['up', '']) // '' says "none", which is not the same as not knowing
  })

  it('refreshes at once when the project’s upstream is changed, and re-measures its tasks', async () => {
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('a')] }]
    planetRefreshReply = true
    S.setUpstreamUrl('p', 'https://github.com/up/stream.git')
    await vi.waitFor(() => expect(checks).toBe(1))
    expect(planetRefreshes).toEqual([['u', 1]])
    expect(planetUpstreams).toEqual(['https://github.com/up/stream.git'])
    S.setUpstreamUrl('p', '')
    await vi.waitFor(() => expect(planetUpstreams).toEqual(['https://github.com/up/stream.git', '']))
  })

  it('asks for a fetch every ten minutes by default, and re-measures the project’s live tasks when one happened', async () => {
    await S.refreshPlanets()
    expect(planetRefreshes).toEqual([['u', 10]])
    expect(checks).toBe(0) // nothing was fetched, so nothing changed

    planetRefreshReply = true
    await S.refreshPlanets()
    expect(checks).toBe(1) // only the ready, unarchived task
  })
  it('uses the global interval, then the project’s own when it has one', async () => {
    settings.autoFetchMinutes.value = 30
    await S.refreshPlanets()
    S.projects.value[0].autoFetchMinutes = 3
    await S.refreshPlanets()
    expect(planetRefreshes).toEqual([['u', 30], ['u', 3]])
  })
  it('does nothing when the interval is 0, globally or for the project, even if the global one is on', async () => {
    settings.autoFetchMinutes.value = 0
    await S.refreshPlanets()
    settings.autoFetchMinutes.value = 10
    S.projects.value[0].autoFetchMinutes = 0
    await S.refreshPlanets()
    expect(planetRefreshes).toEqual([])
  })
  it('ignores a setting that is not a whole number of minutes', () => {
    expect([1.5, -1, '5', NaN, null].map((v) => settings.validMinutes(v))).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect([0, 1, 10].map((v) => settings.validMinutes(v))).toEqual([0, 1, 10])
    expect(settings.autoFetchMinutesFor({ autoFetchMinutes: 2.5 })).toBe(10)
  })
  it('checks when the window is shown or focused again, but never while it is hidden or unfocused', async () => {
    doc.visibilityState = 'hidden'; doc.focused = false
    visibilityHandler(); focusHandler!()
    await new Promise((r) => setTimeout(r, 5))
    expect(planetRefreshes).toEqual([])

    doc.visibilityState = 'visible'
    visibilityHandler()
    await new Promise((r) => setTimeout(r, 5))
    expect(planetRefreshes).toEqual([]) // visible but another window has the focus

    doc.focused = true
    focusHandler!()
    await new Promise((r) => setTimeout(r, 5))
    expect(planetRefreshes).toEqual([['u', 10]])
  })
})

describe('usage statistics', () => {
  // Last in the file: sending a prompt starts a run that these tests never finish, which would make a later usage-meter
  // calibration test see an overlapping run.
  let S: Awaited<ReturnType<typeof loadStore>>
  const used = { messages: [{ kind: 'user' as const, text: 'hi' }] }
  const task = (id: string) => S.projects.value[0].tasks.find((t) => t.id === id)!
  let T: typeof import('../../src/model/telemetry')
  const prompts = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'user' as const, text: `prompt ${i}` }))
  beforeEach(async () => {
    S = await loadStore()
    S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [ready('clean', used), ready('dirty', used), ready('busy', { status: 'running' }), ready('blank', { messages: [] })] }]
    T = await import('../../src/model/telemetry'); T.resetTelemetry()
  })

  it('counts a task archived by the archive action, with its prompts and age in minutes, and no words', async () => {
    S.projects.value[0].tasks.push(ready('aged', { messages: prompts(3), createdAt: Date.now() - 10 * 60_000 }))
    await S.requestArchive(task('aged'))
    const c = T.currentCounters()
    expect(c.archived).toEqual({ done: 0, archive: 1 })
    expect(c.messagesPerTask).toEqual([3])
    expect(c.taskMinutes).toHaveLength(1)
    expect(c.taskMinutes[0]).toBeGreaterThanOrEqual(10)
    expect(c.taskMinutes[0]).toBeLessThan(11)
    expect(JSON.stringify(c)).not.toContain('prompt 0')
  })
  it('counts a task made before creation times were recorded, without a duration', async () => {
    await S.requestArchive(task('clean'))
    expect(T.currentCounters()).toMatchObject({ archived: { done: 0, archive: 1 }, messagesPerTask: [1], taskMinutes: [] })
  })
  it('counts a task finished by Done as done', async () => {
    await S.requestArchive(task('clean'), 'done')
    expect(T.currentCounters().archived).toEqual({ done: 1, archive: 0 })
  })
  it('remembers how it was archived across the unsaved-work question', async () => {
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    await S.requestArchive(task('dirty'), 'done')
    expect(S.archiveRequest.value?.via).toBe('done')
    expect(T.currentCounters().archived).toEqual({ done: 0, archive: 0 }) // not archived yet
    S.confirmArchive()
    expect(T.currentCounters().archived).toEqual({ done: 1, archive: 0 })
  })
  it('counts nothing when the question is cancelled, a blank session is dropped, or the task is busy', async () => {
    repoState = { uncommitted: 1, unpushed: 0, stashes: 0 }
    await S.requestArchive(task('dirty'))
    S.cancelArchive()
    repoState = { uncommitted: 0, unpushed: 0, stashes: 0 }
    await S.requestArchive(task('blank'))
    await S.requestArchive(task('busy'))
    expect(T.currentCounters()).toMatchObject({ archived: { done: 0, archive: 0 }, messagesPerTask: [], taskMinutes: [] })
  })
  it('counts tasks created, projects added and removed, contributes and runs', async () => {
    S.addProject('https://example.com/a/new.git')
    S.addTask('p')
    S.uploadTask(S.projects.value[0], task('clean'))
    S.removeProject(S.projects.value.find((p) => p.gitUrl === 'https://example.com/a/new.git')!.id)
    expect(T.currentCounters()).toMatchObject({ tasksCreated: 1, contribute: 1, features: { project_added: 1, project_removed: 1 } })
  })
  it('counts Engage conversations once and each message', async () => {
    const p = S.projects.value[0]
    S.sendEngage(p, task('clean'), 'first')
    expect(T.currentCounters().engage).toEqual({ sessions: 1, messages: 1 })
    task('clean').engage!.status = 'idle'
    S.sendEngage(p, task('clean'), 'second')
    expect(T.currentCounters().engage).toEqual({ sessions: 1, messages: 2 })
  })
  it('does not count an Engage message that was never sent (empty, or the task is busy)', async () => {
    S.sendEngage(S.projects.value[0], task('clean'), '   ')
    expect(T.currentCounters().engage).toEqual({ sessions: 0, messages: 0 })
  })
  it('counts a task made now with a creation time, so its age can be measured later', async () => {
    S.addTask('p')
    const made = S.projects.value[0].tasks.at(-1)!
    expect(made.createdAt).toBeGreaterThan(Date.now() - 5000)
  })
})

describe('usage at startup', () => {
  it('records the usage the platform reads before any prompt has run', async () => {
    const S = await loadStore()
    await new Promise((r) => setTimeout(r, 0))
    expect(S.usage.value.fiveHour?.utilization).toBe(0.4)
  })
})

describe('new-task pool', () => {
  const DAY = 24 * 60 * 60 * 1000
  const T0 = Date.parse('2026-03-01T09:00:00Z')
  let S: Awaited<ReturnType<typeof loadStore>>
  /** Clones the test holds open until it chooses to finish them, so it can see the state in between. */
  let pending: { id: string; resolve: (path: string) => void; reject: (e: Error) => void }[] = []
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }
  const installed = () => ({ install: { command: 'npm ci', ok: true }, log: ['added 5 packages'], restored: [], hidden: [], webApp: { framework: 'Vite', scripts: ['dev'] }, devCommands: ['npm run dev'] })
  const portResult = (port: number) => ({ log: [`Dev server port for this task: ${port}`], restored: [], hidden: [], webApp: { framework: 'Vite', scripts: ['dev'] }, devCommands: ['npm run dev'], devPort: port })
  const project = (over = {}) => { S.projects.value = [{ id: 'p', name: 'P', gitUrl: 'u', tasks: [], ...over }]; return S.projects.value[0] }
  /** Every clone started is held open; `finishClone` completes the oldest one. */
  const holdClones = () => { cloneImpl = (id) => new Promise((resolve, reject) => pending.push({ id, resolve, reject })) }
  const finishClone = async () => { const c = pending.shift()!; c.resolve(`/c/${c.id}`); await flush(); return `/c/${c.id}` }
  /** A pool of `n` finished entries, made the way the app makes them. */
  async function fillPool(n: number) {
    project({ poolSize: n })
    S.maintainPools()
    for (let i = 0; i < n; i++) { await flush(); await finishClone() }
    await flush()
  }
  const pool = () => S.projects.value[0].pool ?? []
  const task = (i = 0) => S.projects.value[0].tasks[i]

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    S = await loadStore()
    pending = []
    holdClones()
    setupImpl = async (_id, _cwd, _taken, phase) => (phase === 'port' ? portResult(5400) : installed())
  })
  afterEach(async () => {
    // Let any clone still held finish (the store makes one at a time, and remembers that between tests).
    for (let i = 0; i < 10 && pending.length; i++) await finishClone()
    await flush()
    vi.useRealTimers()
  })

  describe('making the pool', () => {
    it('makes nothing by default, or when the size is 0', async () => {
      project()
      S.maintainPools()
      project({ poolSize: 0 })
      S.maintainPools()
      await flush()
      expect(cloneCalls).toHaveLength(0)
      expect(pool()).toHaveLength(0)
    })
    it('treats a negative, fractional or non-numeric size as no pool, and caps a large one', () => {
      expect(S.poolTarget({ poolSize: -3 } as any)).toBe(0)
      expect(S.poolTarget({ poolSize: NaN } as any)).toBe(0)
      expect(S.poolTarget({ poolSize: 2.9 } as any)).toBe(2)
      expect(S.poolTarget({ poolSize: 99 } as any)).toBe(5)
      expect(S.poolTarget({} as any)).toBe(0)
    })
    it('clones in the background, one at a time, until the pool is full', async () => {
      project({ poolSize: 2 })
      S.maintainPools()
      expect(pool()).toMatchObject([{ state: 'preparing' }])
      expect(cloneCalls).toHaveLength(1)
      S.maintainPools() // a second check while one is being made does not start another
      expect(cloneCalls).toHaveLength(1)
      await finishClone()
      expect(pool().map((e) => e.state)).toEqual(['ready', 'preparing']) // the next starts by itself
      expect(cloneCalls).toHaveLength(2)
      await finishClone()
      expect(pool().map((e) => e.state)).toEqual(['ready', 'ready'])
      S.maintainPools()
      await flush()
      expect(cloneCalls).toHaveLength(2) // full: nothing more
    })
    it('clones from the project origin and upstream', async () => {
      project({ poolSize: 1, upstreamUrl: 'up' })
      S.maintainPools()
      expect(cloneCalls).toEqual([['u', 'up']])
    })
    it('installs dependencies but does not choose a dev-server port', async () => {
      await fillPool(1)
      expect(setupCalls).toHaveLength(1)
      expect(setupCalls[0]).toMatchObject({ phase: 'install', taken: [], cwd: pool()[0].path })
      expect(pool()[0]).toMatchObject({ state: 'ready', createdAt: T0 })
      expect(pool()[0].setup?.devPort).toBeUndefined()
    })
    it('does not hand an entry out while it is still being installed', async () => {
      let finish!: (r: unknown) => void
      setupImpl = () => new Promise((r) => (finish = r))
      project({ poolSize: 1 })
      S.maintainPools()
      await finishClone()
      expect(pool()[0].state).toBe('preparing')
      S.addTask('p')
      expect(task().checkout?.state).toBe('cloning') // a normal clone: the unfinished entry was left alone
      finish(installed()); await flush()
      expect(pool()[0].state).toBe('ready')
    })
    it('keeps an entry whose install failed (the task shows the error, as for any task)', async () => {
      setupImpl = async () => ({ ...installed(), install: { command: 'npm ci', ok: false, error: 'boom' } })
      await fillPool(1)
      expect(pool()[0].state).toBe('ready')
      S.addTask('p')
      await flush()
      expect(task().setup?.error).toBe('boom')
    })
    it('keeps an entry when the setup call itself rejects', async () => {
      setupImpl = async () => { throw new Error('no backend') }
      await fillPool(1)
      expect(pool()).toHaveLength(1)
      expect(pool()[0].state).toBe('ready')
    })
    it('drops an entry whose clone failed, and tries again at the next check, not at once', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      pending.shift()!.reject(new Error('offline'))
      await flush()
      expect(pool()).toHaveLength(0)
      expect(cloneCalls).toHaveLength(1) // no retry loop
      S.maintainPools()
      expect(cloneCalls).toHaveLength(2)
      expect(pool()).toHaveLength(1)
    })
    it('makes each project its own pool', async () => {
      S.projects.value = [{ id: 'a', name: 'A', gitUrl: 'ua', poolSize: 1, tasks: [] }, { id: 'b', name: 'B', gitUrl: 'ub', poolSize: 1, tasks: [] }]
      S.maintainPools()
      await finishClone(); await flush()
      await finishClone(); await flush()
      expect(cloneCalls.map((c) => c[0]).sort()).toEqual(['ua', 'ub'])
      expect(S.projects.value.map((p) => p.pool?.length)).toEqual([1, 1])
    })
    it('maintains only the project it is given', async () => {
      S.projects.value = [{ id: 'a', name: 'A', gitUrl: 'ua', poolSize: 1, tasks: [] }, { id: 'b', name: 'B', gitUrl: 'ub', poolSize: 1, tasks: [] }]
      S.maintainPools(S.projects.value[1])
      expect(cloneCalls.map((c) => c[0])).toEqual(['ub'])
    })
  })

  describe('using the pool', () => {
    it('gives a new task a ready entry instead of cloning', async () => {
      await fillPool(1)
      const path = pool()[0].path!
      cloneCalls.length = 0
      S.addTask('p')
      expect(task().checkout).toMatchObject({ state: 'setup', path })
      expect(task().status).toBe('running')
      await flush()
      expect(updateCalls).toEqual([path])
      expect(task().checkout).toEqual({ state: 'ready', path })
      expect(task().status).toBe('idle')
      expect(pool().some((e) => e.path === path)).toBe(false) // it is the task's now
      expect(S.selectedId.value).toBe(task().id)
    })
    it('chooses the dev-server port only now, and avoids ports other tasks hold', async () => {
      await fillPool(1)
      S.projects.value[0].tasks.push(makeTask({ id: 'other', devPort: 5401 }))
      setupCalls.length = 0
      S.addTask('p')
      await flush()
      expect(setupCalls).toHaveLength(1)
      expect(setupCalls[0]).toMatchObject({ phase: 'port', taken: [5401] })
      expect(task(1).devPort).toBe(5400)
    })
    it('keeps what the install found when the port step is added', async () => {
      await fillPool(1)
      S.addTask('p')
      await flush()
      expect(task().setup).toMatchObject({ command: 'npm ci', error: undefined, framework: 'Vite', devCommands: ['npm run dev'] })
      expect(task().setup?.log).toEqual(['added 5 packages', 'Dev server port for this task: 5400'])
    })
    it('only pulls and does not reinstall when nothing changed', async () => {
      await fillPool(1)
      setupCalls.length = 0
      updateImpl = async () => ({ changed: false })
      S.addTask('p')
      await flush()
      expect(setupCalls.map((c) => c.phase)).toEqual(['port'])
    })
    it('reinstalls (all of setup, with the port) when the pull brought in changes', async () => {
      await fillPool(1)
      setupCalls.length = 0
      updateImpl = async () => ({ changed: true })
      setupImpl = async () => ({ ...installed(), devPort: 5402 })
      S.addTask('p')
      await flush()
      expect(setupCalls).toHaveLength(1)
      expect(setupCalls[0].phase).toBeUndefined() // not just the port
      expect(task().devPort).toBe(5402)
      expect(task().checkout?.state).toBe('ready')
    })
    it('stays in the setup state while it is being brought up to date', async () => {
      await fillPool(1)
      let done!: (r: { changed: boolean }) => void
      updateImpl = () => new Promise((r) => (done = r))
      S.addTask('p')
      await flush()
      expect(task().checkout?.state).toBe('setup')
      expect(setupCalls.filter((c) => c.phase === 'port')).toHaveLength(0)
      done({ changed: false }); await flush()
      expect(task().checkout?.state).toBe('ready')
    })
    it('uses the entry as it is when the pull fails (offline)', async () => {
      await fillPool(1)
      updateImpl = async () => { throw new Error('offline') }
      S.addTask('p')
      await flush()
      expect(task().checkout?.state).toBe('ready')
      expect(task().devPort).toBe(5400)
    })
    it('tells the user when the port step fails, without losing the task', async () => {
      await fillPool(1)
      setupImpl = async () => { throw new Error('no free port') }
      S.addTask('p')
      await flush()
      expect(task().checkout?.state).toBe('ready')
      expect(task().setup?.error).toMatch(/no free port/)
    })
    it('starts the dev server once the port is chosen, if the project has a command', async () => {
      await fillPool(1)
      S.projects.value[0].devCommand = 'npm run dev'
      S.addTask('p')
      await flush()
      expect(devStarts).toHaveLength(1)
      expect(devStarts[0]).toMatchObject({ taskId: task().id, port: 5400 })
    })
    it('asks for the dev command, as for any task, when the project has none yet', async () => {
      await fillPool(1)
      S.addTask('p')
      await flush()
      expect(devStarts).toHaveLength(0)
      expect(task().awaitingDevCommand).toBe(true)
    })
    it('starts no dev server for a pooled entry before it is used', async () => {
      project({ poolSize: 1, devCommand: 'npm run dev' })
      S.maintainPools()
      await finishClone(); await flush()
      expect(devStarts).toHaveLength(0)
    })
    it('replaces the entry it used', async () => {
      await fillPool(1)
      cloneCalls.length = 0
      S.addTask('p')
      expect(pool().map((e) => e.state)).toEqual(['preparing'])
      expect(cloneCalls).toHaveLength(1)
    })
    it('uses the oldest entries first', async () => {
      project({ poolSize: 2 })
      S.maintainPools()
      await finishClone(); await flush()
      vi.setSystemTime(T0 + 1000)
      await finishClone(); await flush()
      const [first, second] = pool().map((e) => e.path)
      S.addTask('p'); await flush()
      expect(task(0).checkout).toMatchObject({ path: first })
      S.addTask('p'); await flush()
      expect(task(1).checkout).toMatchObject({ path: second })
    })
    it('clones the usual way when the pool is empty or still being made', async () => {
      project({ poolSize: 1 })
      S.addTask('p')
      expect(task().checkout?.state).toBe('cloning')
      expect(pool()).toHaveLength(1) // and the pool starts filling for next time
    })
    it('with no pool, does all of the setup after the clone, as before', async () => {
      project()
      S.addTask('p')
      await finishClone(); await flush()
      expect(setupCalls).toHaveLength(1)
      expect(setupCalls[0].phase).toBeUndefined()
      expect(updateCalls).toHaveLength(0)
      expect(task().checkout?.state).toBe('ready')
    })
    it('does not touch another project’s pool', async () => {
      S.projects.value = [{ id: 'a', name: 'A', gitUrl: 'ua', poolSize: 1, tasks: [] }, { id: 'b', name: 'B', gitUrl: 'ub', tasks: [] }]
      S.maintainPools()
      await finishClone(); await flush()
      S.addTask('b')
      expect(S.projects.value[1].tasks[0].checkout?.state).toBe('cloning')
      expect(S.projects.value[0].pool).toHaveLength(1)
    })
  })

  describe('expiry', () => {
    it('keeps an entry just under two days old and uses it', async () => {
      await fillPool(1)
      vi.setSystemTime(T0 + 2 * DAY - 1000)
      S.maintainPools()
      expect(removed).toEqual([])
      const path = pool()[0].path!
      S.addTask('p')
      await flush()
      expect(task().checkout).toMatchObject({ path })
    })
    it('deletes an entry two days old, and starts a fresh one', async () => {
      await fillPool(1)
      const old = pool()[0].path!
      cloneCalls.length = 0
      vi.setSystemTime(T0 + 2 * DAY)
      S.maintainPools()
      expect(removed).toEqual([old])
      expect(removeForce).toEqual([true]) // nothing in it is anyone’s work
      expect(pool().map((e) => e.state)).toEqual(['preparing'])
      expect(cloneCalls).toHaveLength(1)
    })
    it('never gives a new task an entry past its age, even before the next check removes it', async () => {
      await fillPool(1)
      vi.setSystemTime(T0 + 3 * DAY)
      S.addTask('p')
      expect(task().checkout?.state).toBe('cloning')
      expect(updateCalls).toHaveLength(0)
      expect(removed).toHaveLength(1) // the stale one is deleted by the refill
    })
    it('expires entries independently, by their own age', async () => {
      project({ poolSize: 2 })
      S.maintainPools()
      await finishClone(); await flush()
      vi.setSystemTime(T0 + DAY)
      await finishClone(); await flush()
      const [older, newer] = pool().map((e) => e.path)
      vi.setSystemTime(T0 + 2 * DAY + 1000) // the first is over two days old, the second only just over one
      S.maintainPools()
      expect(removed).toEqual([older])
      expect(pool().map((e) => e.path)).toContain(newer)
    })
    it('starts the age from when the entry became ready, not from when it was begun', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      vi.setSystemTime(T0 + 1.9 * DAY) // a very slow clone
      await finishClone(); await flush()
      expect(pool()[0].createdAt).toBe(T0 + 1.9 * DAY)
      vi.setSystemTime(T0 + 2.5 * DAY)
      S.maintainPools()
      expect(removed).toEqual([])
    })
    it('does not expire an entry that is still being made', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      vi.setSystemTime(T0 + 20 * 60_000) // long past the two days only after the 30 minutes allowed for making it; see below
      S.maintainPools()
      expect(pool()).toMatchObject([{ state: 'preparing' }])
      expect(cancelled).toEqual([])
    })
    it('gives up on a clone that never finishes, so it does not stop the pool being made', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      await flush()
      expect(pending).toHaveLength(1) // held open: never settles
      vi.setSystemTime(T0 + 10 * 60_000)
      S.maintainPools()
      expect(pending).toHaveLength(1) // still within its time: not started again
      vi.setSystemTime(T0 + 31 * 60_000)
      S.maintainPools()
      expect(cancelled).toContain(pending[0].id)
      await flush()
      expect(pool()).toEqual([]) // it waits for the next check rather than starting at once
      S.maintainPools(); await flush()
      expect(pending).toHaveLength(2) // a new attempt began
      expect(pool()).toMatchObject([{ state: 'preparing' }])
      expect(pool()[0].id).not.toBe(pending[0].id)
    })
    it('lets another project’s pool be made once a stuck clone for the first is given up', async () => {
      S.projects.value = [{ id: 'a', name: 'A', gitUrl: 'ua', tasks: [], poolSize: 1 }, { id: 'b', name: 'B', gitUrl: 'ub', tasks: [], poolSize: 1 }]
      S.maintainPools()
      await flush()
      expect(pending).toHaveLength(1) // A's, which hangs; B waits its turn
      vi.setSystemTime(T0 + 31 * 60_000)
      S.maintainPools()
      await flush()
      expect(S.projects.value[1].pool?.length ?? 0).toBeGreaterThan(0)
    })
    it('when a clone given up on finally finishes, deletes what it made and does not disturb its replacement', async () => {
      project({ poolSize: 1 })
      S.maintainPools(); await flush()
      const stuck = pending[0]
      vi.setSystemTime(T0 + 31 * 60_000)
      S.maintainPools(); await flush()
      S.maintainPools(); await flush() // the replacement
      stuck.resolve('/c/stuck'); await flush()
      expect(removed).toContain('/c/stuck')
      expect(pool()).toMatchObject([{ state: 'preparing' }]) // the replacement is still being made
      expect(pool()[0].path).toBeUndefined()
    })
    it('keeps an install that never finishes from being handed to a new task, which clones for itself', async () => {
      project({ poolSize: 1 })
      S.maintainPools(); await flush()
      const endInstalls: ((r: any) => void)[] = []
      setupImpl = () => new Promise((r) => endInstalls.push(r))
      await finishClone() // cloned; the install now hangs
      expect(pool()).toMatchObject([{ state: 'preparing', path: expect.any(String) }])
      S.addTask('p'); await flush()
      expect(task().checkout?.state).toBe('cloning') // its own clone, not the pool's
      await finishClone(); await flush()
      expect(task().checkout?.state).toBe('ready')
      expect(pool()).toHaveLength(1)
      for (const end of endInstalls) end(installed())
      await flush() // (the store makes one entry at a time, and remembers that between tests)
    })
    it('a task made from an entry that is nearly expired is not affected by its later expiry', async () => {
      await fillPool(1)
      vi.setSystemTime(T0 + 2 * DAY - 1000)
      S.addTask('p')
      await flush()
      vi.setSystemTime(T0 + 10 * DAY)
      S.maintainPools()
      expect(removed).not.toContain(task().checkout && (task().checkout as { path: string }).path)
      expect(task().checkout?.state).toBe('ready')
    })
    it('reinstalls an old entry when the pull shows the project changed meanwhile', async () => {
      await fillPool(1)
      vi.setSystemTime(T0 + 1.5 * DAY)
      updateImpl = async () => ({ changed: true })
      setupCalls.length = 0
      S.addTask('p')
      await flush()
      expect(setupCalls.map((c) => c.phase)).toEqual([undefined])
    })
  })

  describe('changing the size', () => {
    it('removes entries beyond a smaller size, the newest first', async () => {
      project({ poolSize: 3 })
      S.maintainPools()
      for (let i = 0; i < 3; i++) { vi.setSystemTime(T0 + i * 1000); await flush(); await finishClone() }
      await flush()
      const paths = pool().map((e) => e.path!)
      S.projects.value[0].poolSize = 1
      S.maintainPools(S.projects.value[0])
      expect(removed).toEqual([paths[2], paths[1]])
      expect(pool().map((e) => e.path)).toEqual([paths[0]])
    })
    it('removes the whole pool when set to 0 (or cleared)', async () => {
      await fillPool(2)
      const paths = pool().map((e) => e.path!)
      S.projects.value[0].poolSize = undefined
      S.maintainPools(S.projects.value[0])
      expect(removed.sort()).toEqual(paths.sort())
      expect(S.projects.value[0].pool).toBeUndefined()
      cloneCalls.length = 0
      S.maintainPools()
      expect(cloneCalls).toHaveLength(0)
    })
    it('grows to a larger size', async () => {
      await fillPool(1)
      S.projects.value[0].poolSize = 2
      S.maintainPools(S.projects.value[0])
      await finishClone(); await flush()
      expect(pool()).toHaveLength(2)
    })
    it('cancels a clone in progress when the pool is switched off, and deletes it if it finishes anyway', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      const id = pending[0].id
      S.projects.value[0].poolSize = 0
      S.maintainPools(S.projects.value[0])
      expect(cancelled).toEqual([id])
      expect(pool()).toHaveLength(0)
      await finishClone() // too late to stop: the copy is not wanted
      expect(removed).toEqual([`/c/${id}`])
      expect(pool()).toHaveLength(0)
      expect(setupCalls).toHaveLength(0) // and nothing is installed into it
    })
    it('deletes an entry that is switched off while it is being installed, once that ends', async () => {
      let finish!: (r: unknown) => void
      setupImpl = () => new Promise((r) => (finish = r))
      project({ poolSize: 1 })
      S.maintainPools()
      const path = await finishClone()
      S.projects.value[0].poolSize = 0
      S.maintainPools(S.projects.value[0])
      expect(removed).toEqual([path]) // removed at once, as its path is known
      finish(installed()); await flush()
      expect(removed.filter((p) => p === path).length).toBeGreaterThanOrEqual(1)
      expect(pool()).toHaveLength(0)
    })
  })

  describe('removing a project', () => {
    it('deletes its pooled checkouts, which no task owns', async () => {
      await fillPool(2)
      const paths = pool().map((e) => e.path!)
      S.removeProject('p')
      expect(removed.sort()).toEqual(paths.sort())
      expect(S.projects.value).toHaveLength(0)
    })
    it('cancels a pooled clone still in progress', async () => {
      project({ poolSize: 1 })
      S.maintainPools()
      const id = pending[0].id
      S.removeProject('p')
      expect(cancelled).toEqual([id])
    })
  })

  describe('saving and loading', () => {
    it('keeps ready entries across a restart and drops the ones that were still being made', () => {
      const p = { id: 'p', name: 'P', gitUrl: 'u', poolSize: 2, tasks: [], pool: [
        { id: 'a', createdAt: T0, state: 'ready' as const, path: '/c/a', setup: { log: [], restored: [], hidden: [] } },
        { id: 'b', createdAt: T0, state: 'preparing' as const },
        { id: 'c', createdAt: T0, state: 'ready' as const }, // ready but no folder: unusable
      ] }
      const out = deserialize(serialize([p], undefined)).projects[0]
      expect(out.poolSize).toBe(2)
      expect(out.pool?.map((e) => e.id)).toEqual(['a'])
    })
    it('loads projects saved before pools existed', () => {
      const out = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [] }], undefined)).projects[0]
      expect(out.pool).toBeUndefined()
      expect(out.poolSize).toBeUndefined()
    })
    it('keeps the age of a saved entry, so one that expired while the app was closed is removed at the next check', async () => {
      const saved = deserialize(serialize([{ id: 'p', name: 'P', gitUrl: 'u', poolSize: 1, tasks: [], pool: [{ id: 'a', createdAt: T0, state: 'ready', path: '/c/a' }] }], undefined))
      S.projects.value = saved.projects
      vi.setSystemTime(T0 + 4 * DAY)
      S.maintainPools()
      expect(removed).toEqual(['/c/a'])
      expect(pool().map((e) => e.state)).toEqual(['preparing'])
    })
  })
})
