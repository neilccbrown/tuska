import { computed, ref, toRaw, watch } from 'vue'
import { platform, type CacheAnomaly, type CiRun, type CommitCi, type Issue, type PullRequest, type RepoState, type RepoStats, type SetupResult } from '../platform'
import type { AgentEvent } from '../../electron/agentEvents'
import { isRemoteUrl, projectNameFromUrl } from './git'
import { applyAgentEvent, fail, needsSignIn, provisionalTitle, clearBackground } from './events'
import { decideFinish, doneWhenFor, loadFinishTiming } from './finish'
import { capabilitiesOf, harnessOf } from './harness'
import { inlineImageType } from '../../electron/attachments'
import { taskLabel } from './taskLabel'
import type { HarnessId } from '../../electron/agentEvents'
import { aiForTask, autoFetchMinutesFor, engageInstructions, fastInstallFor, starterPrompt, gitTargetFor, harnessFor, instructionsFor, playFinishSound, reviewPromptText, uploadPromptFor, verificationFor } from './settings'
import { trimArchived } from './archiveTrim'
import { deserialize, restoreTypes } from './persist'
import { createSaveScheduler, onlyDraftsChanged } from './saveScheduler'
import { identifyMessages, stateChanges, stateJson, stateObject } from './snapshot'
import { applyOps } from '../../electron/stateOps'
import { DEFAULT_POLL, nextDelay } from './polling'
import { ENGAGE_STARTERS } from './engage'
import { noteInit } from './slashCommands'
import { cacheAnomaly } from './promptCache'
import { progressContext } from './progress'
import { canResend, isBusy, queueHeld } from './taskState'
import { emptyUsage, finishRun, readingFromEvent, recordAllowance, recordReading, type UsageState, type UsageWindow } from './usage'
import { REVIEW_COMMENTS_FORMAT, taskTypeById, type TaskTypeId } from './taskTypes'
import { noteArchived, noteContribute, noteEngage, noteFeature, noteRun, noteTaskCreated, noteWebApp, startTelemetry } from './telemetry'
import { MAX_POOL_SIZE, POOL_MAX_AGE_MS, POOL_PREPARE_TIMEOUT_MS, type DoneWhen, type PoolEntry, type Project, type Task } from './types'

export const projects = ref<Project[]>([])
export const selectedId = ref<string>()
/** A message to scroll into view in a task (set by project search; ChatView clears it once shown). */
export const jumpTo = ref<{ taskId: string; index: number; pane?: 'engage' } | null>(null)

/** What the latest finished run showed about its agent's sign-in, which the startup check cannot know has changed. */
export const runSignIn = ref<{ harness: HarnessId; signedOut: boolean }>()

/** Working copies that could not be deleted, so the user can be told they are still on disk. */
export const removalFailures = ref<{ taskId: string; task: string; path: string; error: string }[]>([])
export const dismissRemovalFailure = (taskId: string) => { removalFailures.value = removalFailures.value.filter((f) => f.taskId !== taskId) }

function noteRemovalFailure(task: Task, path: string, e: unknown) {
  dismissRemovalFailure(task.id) // one notice for each task
  removalFailures.value.push({ taskId: task.id, task: taskLabel(task), path, error: String((e as Error)?.message ?? e) })
}

export const selected = computed(() => {
  for (const project of projects.value) {
    const task = project.tasks.find((t) => t.id === selectedId.value)
    if (task) return { project, task }
  }
})

/** RFC 4122 v4 UUID (works in any context, unlike crypto.randomUUID which needs a secure one). */
function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** False while another client of the same server is doing the background work and reading agents' events (see src/platform/sync.ts). */
const leading = () => platform.shared?.isLeader() ?? true

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

function findTask(taskId: string): Task | undefined {
  for (const p of projects.value) {
    for (const t of p.tasks) {
      if (t.id === taskId) return t
      if (t.engage?.id === taskId) return t.engage // the Engage pane's own session
    }
  }
}

/**
 * The new-project wizard's first step: makes the project's shared history (so the first task clones quickly) and looks
 * at the repository. `planetCreated` tells the wizard whether to remove it again if it is cancelled.
 */
export const probeProject = (gitUrl: string) => platform.probeRepo(gitUrl)

/** Removes the shared history a cancelled wizard made. Best effort. */
export const findForkParent = (gitUrl: string) => platform.findForkParent(gitUrl).catch(() => undefined)
export const discardProbe = (gitUrl: string) => platform.discardPlanet(gitUrl).catch(() => false)

export function addProject(gitUrl: string, upstreamUrl?: string, devCommand?: string, contributeCommand?: string, doneWhen?: DoneWhen, gitTarget?: string, runCommand?: string, trusted?: boolean) {
  const project: Project = { id: newId('proj'), name: projectNameFromUrl(gitUrl), gitUrl, upstreamUrl: upstreamUrl || undefined, devCommand: devCommand?.trim() || undefined, runCommand: runCommand?.trim() || undefined, tasks: [] }
  if (contributeCommand?.trim()) project.prompts = { upload: contributeCommand.trim() }
  if (doneWhen && doneWhen !== 'ci') project.doneWhen = doneWhen
  if (gitTarget?.trim()) project.gitTarget = gitTarget.trim()
  if (trusted) project.trusted = true
  projects.value.push(project)
  noteFeature('project_added')
  void refreshStats(project.id)
}

/**
 * Changes a project's remotes and, if given, its dev-server command. Existing checkouts are unaffected; new tasks clone
 * from the new origin. A blank command forgets the saved one, so the next task asks again (unless the user had
 * chosen not to start dev servers, which stays chosen).
 */
/** Sets (or, with an empty URL, clears) where a project's open issues and pull requests are read from. */
export function setUpstreamUrl(projectId: string, upstreamUrl: string) {
  const p = projects.value.find((p) => p.id === projectId)
  if (!p) return
  p.upstreamUrl = upstreamUrl.trim() || undefined
  void refreshStats(p.id)
  // The shared history (and every checkout) follows the project's upstream: a changed one is picked up at once.
  if (p.tasks.some((t) => !t.archived && t.checkout?.state === 'ready')) void platform.refreshPlanet(p.gitUrl, 1, p.upstreamUrl ?? '').then(async (r) => { if (r) await Promise.all(p.tasks.filter((t) => !t.archived && t.checkout?.state === 'ready').map(refreshRepoState)) }).catch(() => {})
}

/**
 * Switches a project to another origin URL, if it is the same repository (the same history, however it is reached).
 * Existing tasks are re-pointed at the new URL too. Resolves `ok: false` and changes nothing if the histories are
 * unrelated; rejects, also changing nothing, if the new URL cannot be fetched.
 */
export async function changeProjectOrigin(projectId: string, newUrl: string) {
  const p = projects.value.find((p) => p.id === projectId)
  if (!p) return { ok: false as const, reason: 'unverifiable' as const }
  const result = await platform.changeOrigin(p.gitUrl, newUrl)
  if (result.ok) {
    p.gitUrl = newUrl
    void refreshStats(p.id)
  }
  return result
}

/**
 * Removes a project from Tuska: every task (open and archived) and all of the project's own settings, which live on the
 * project. Running agents and dev servers are stopped. Working copies already on disk are left alone.
 */
export function removeProject(projectId: string) {
  const project = projects.value.find((p) => p.id === projectId)
  if (!project) return
  for (const t of project.tasks) {
    stopDevServer(t)
    interruptTask(t)
    if (t.engage) interruptTask(t.engage)
  }
  if (project.tasks.some((t) => t.id === selectedId.value)) selectedId.value = undefined
  for (const e of [...(project.pool ?? [])]) discardPoolEntry(project, e)
  projects.value = projects.value.filter((p) => p.id !== projectId)
  delete projectStats.value[projectId]
  noteFeature('project_removed')
}

// ---- Dev servers ----

const projectOf = (task: Task) => projects.value.find((p) => p.tasks.some((t) => t.id === task.id))
const devServerLive = (task: Task) => task.devServer?.status === 'starting' || task.devServer?.status === 'running'

/**
 * Remembers how to start a project's dev server and starts it for every task that was waiting for the answer.
 * An empty command means "don't start one automatically" (the Start button asks again).
 */
export function setDevCommand(project: Project, command: string) {
  project.devCommand = command.trim()
  for (const t of project.tasks) {
    if (!t.awaitingDevCommand) continue
    t.awaitingDevCommand = undefined
    if (project.devCommand) startDevServer(t)
  }
}

/** Starts the task's dev server on its own port, or, if the project has no command yet, asks for one. */
export function startDevServer(task: Task) {
  const project = projectOf(task)
  if (!project || task.checkout?.state !== 'ready' || !task.devPort || task.archived) return
  if (!project.devCommand) { task.awaitingDevCommand = true; return }
  if (devServerLive(task)) return
  task.awaitingDevCommand = undefined
  task.devServer = { status: 'starting', log: [] }
  platform.startDevServer({ taskId: task.id, cwd: task.checkout.path, port: task.devPort, command: project.devCommand }).catch((e) => {
    task.devServer = { status: 'failed', log: [String(e?.message ?? e)] }
  })
}

export function stopDevServer(task: Task) {
  if (!devServerLive(task)) return
  platform.stopDevServer(task.id).catch(() => { /* already gone */ })
}

// ---- Run commands ----

const runLive = (task: Task) => task.run?.status === 'running'

/** The Run button: runs the project's run command in the task's checkout, or, if it has none yet, asks for one. */
export function runCommand(task: Task) {
  const project = projectOf(task)
  if (!project || task.checkout?.state !== 'ready' || task.archived) return
  if (!project.runCommand) { task.awaitingRunCommand = true; return }
  if (runLive(task)) return
  task.awaitingRunCommand = undefined
  noteRun()
  task.run = { status: 'running', log: [] }
  platform.startRunCommand({ taskId: task.id, cwd: task.checkout.path, command: project.runCommand }).catch((e) => {
    task.run = { status: 'failed', log: [String(e?.message ?? e)] }
  })
}

export function stopRunCommand(task: Task) {
  if (!runLive(task)) return
  platform.stopRunCommand(task.id).catch(() => { /* already gone */ })
}

/** Remembers how to run a project (for every task in it) and, if a task was asking, runs it there. Blank forgets the command. */
export function setRunCommand(project: Project, command: string) {
  project.runCommand = command.trim() || undefined
  for (const t of project.tasks) {
    if (!t.awaitingRunCommand) continue
    t.awaitingRunCommand = undefined
    if (project.runCommand) runCommand(t)
  }
}

// ---- Project status (open issues, CI queue) ----

export interface ProjectStats extends RepoStats {
  loading: boolean
  /** Set when the backend itself couldn't be reached. */
  failure?: string
  /** The CI figures for the upstream repo, when the project has one that differs from origin (the main fields are origin's). */
  upstreamCi?: RepoStats
}
export const projectStats = ref<Record<string, ProjectStats>>({})

/** True for projects that might have status figures (the backend says if the host turns out not to be queryable). */
export const hasStatus = (p: Project) => isRemoteUrl(p.upstreamUrl || p.gitUrl) || isRemoteUrl(p.gitUrl)

const statsTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** When each project's post-push burst of frequent checks ends. */
const burstUntil = new Map<string, number>()

/**
 * Fetches a project's status, then schedules the next check: rarely when CI is idle, often while a run is live
 * or right after the agent pushed (see polling.ts). Calling this again replaces any scheduled check.
 * Issues live in the upstream repo when there is one (forks usually have none); CI runs on origin.
 */
export async function refreshStats(projectId: string) {
  clearTimeout(statsTimers.get(projectId))
  statsTimers.delete(projectId)
  const p = projects.value.find((p) => p.id === projectId)
  if (!p || !hasStatus(p)) return
  const prev = projectStats.value[projectId]
  projectStats.value[projectId] = { ...(prev ?? { errors: {} }), loading: true, failure: undefined }
  try {
    const up = p.upstreamUrl && p.upstreamUrl !== p.gitUrl && isRemoteUrl(p.upstreamUrl) ? p.upstreamUrl : undefined
    const [s, upstreamCi] = await Promise.all([
      platform.getRepoStats({ issuesUrl: p.upstreamUrl || p.gitUrl, ciUrl: p.gitUrl }),
      up ? platform.getRepoStats({ ciUrl: up }).catch(() => undefined) : undefined,
    ])
    projectStats.value[projectId] = { ...s, upstreamCi, loading: false }
  } catch (e: any) {
    projectStats.value[projectId] = { ...(prev ?? { errors: {} }), loading: false, failure: String(e?.message ?? e) }
  }
  scheduleStats(projectId)
}

function scheduleStats(projectId: string) {
  clearTimeout(statsTimers.get(projectId))
  const st = projectStats.value[projectId]
  const stats = st && { ...st, ciQueued: (st.ciQueued ?? 0) + (st.upstreamCi?.ciQueued ?? 0), ciRunning: (st.ciRunning ?? 0) + (st.upstreamCi?.ciRunning ?? 0) }
  const delay = nextDelay({ now: Date.now(), burstUntil: burstUntil.get(projectId) ?? 0, stats })
  statsTimers.set(projectId, setTimeout(() => {
    // Nobody is looking at a hidden window; check again the moment they come back (see visibilitychange below).
    if (document.visibilityState === 'visible') void refreshStats(projectId)
    else scheduleStats(projectId)
  }, delay))
}

/** The agent just pushed: CI is probably about to start, so check now and keep checking briefly. */
function noteRemoteUpdated(task: Task, superseded = false) {
  // Whatever pushed it (the Contribute button, or a chat about fixing CI), the task now has a pushed commit to wait on,
  // so the button is "Done" rather than "Archive" (which would not wait for CI). The next prompt clears this again.
  // Unless a newer prompt has been sent since (the news can be slow): that prompt cleared "Done" and must stay cleared.
  if (!task.archived && !superseded) task.uploaded = true
  const project = projects.value.find((p) => p.tasks.some((t) => t.id === task.id))
  if (!project) return
  burstUntil.set(project.id, Date.now() + DEFAULT_POLL.burstDurationMs)
  void refreshStats(project.id)
}

// ---- Work that exists only in a task's checkout ----

/** Latest uncommitted / unpushed / stashed counts per task id; refreshed when a run finishes. Not persisted. */
export const repoStates = ref<Record<string, RepoState>>({})

/** Re-inspects a task's checkout. Failures are ignored: the indicator just keeps its last value. */
export async function refreshRepoState(task: Task) {
  if (task.checkout?.state !== 'ready') return
  try {
    repoStates.value[task.id] = await platform.getRepoState(task.checkout.path, gitTargetFor(projectOf(task)))
  } catch { /* checkout gone or no backend */ }
}

/** After the user saves a file in the task's file view: updates the +/- counts, and the description if nothing else has happened. */
export function noteManualEdit(task: Task, path: string) {
  noteFeature('file_edited')
  void refreshRepoState(task)
  if (task.description && !task.manualEdit) return
  const name = path.split('/').pop() || path
  const done = task.manualEdit ? (task.description ?? '').replace(/^Manually edited /, '').split(', ') : []
  if (!done.includes(name)) done.push(name)
  task.description = `Manually edited ${done.join(', ')}`
  task.title ||= `Edited ${name}`
  task.manualEdit = true
}

/** Re-measures a project's checkouts after its target branch changes (called once the user stops typing). */
const targetTimers = new Map<string, ReturnType<typeof setTimeout>>()
export function gitTargetChanged(project: Project) {
  clearTimeout(targetTimers.get(project.id))
  targetTimers.set(project.id, setTimeout(() => project.tasks.forEach((t) => void refreshRepoState(t)), 500))
}

/** False only when the checkout is known to hold nothing that isn't already pushed; unknown counts as "might have some". */
export function hasUnsavedWork(task: Task): boolean {
  const r = repoStates.value[task.id]
  return !r || r.uncommitted > 0 || r.unpushed > 0
}

/** True while the user is at the window: visible and focused. Auto-fetching only happens then. */
function windowInUse(): boolean {
  return document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus())
}

/**
 * Asks the backend to bring each active project's shared history up to date, unless that already happened within the
 * project's auto-fetch interval (a new task, the file browser and earlier refreshes count), then re-measures that
 * project's tasks: merging a task's work upstream only shows in its +/- counts once the target branch is known to have
 * moved. A project whose interval is 0 is left alone.
 */
export async function refreshPlanets() {
  if (!leading()) return
  for (const p of projects.value) {
    const minutes = autoFetchMinutesFor(p)
    const tasks = p.tasks.filter((t) => !t.archived && t.checkout?.state === 'ready')
    if (!minutes || !tasks.length) continue
    try {
      if (await platform.refreshPlanet(p.gitUrl, minutes, p.upstreamUrl ?? '')) await Promise.all(tasks.map(refreshRepoState))
    } catch { /* offline, or no backend: try again next time */ }
  }
}

/**
 * Keeps the planets fresh, but only while the window is in use: a check every minute while it is, and one as soon as
 * it comes back to the foreground (so time spent away is made up for at once if a fetch is due). Cheap when nothing is
 * due, because the backend only fetches once the interval has passed.
 */
function startPlanetRefresh() {
  const check = () => { if (windowInUse()) void refreshPlanets() }
  setInterval(check, 60_000)
  setInterval(() => maintainPools(), 60_000)
  maintainPools()
  document.addEventListener('visibilitychange', check)
  window.addEventListener('focus', check)
}

function startStatsPolling() {
  const all = () => projects.value.forEach((p) => void refreshStats(p.id))
  all()
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') all() })
}

/** Creates a task and immediately starts cloning the project into a fresh checkout. */
export function addTask(projectId: string) {
  const project = projects.value.find((p) => p.id === projectId)
  if (!project) return
  const pooled = takePoolEntry(project)
  project.tasks.push({
    id: newId('task'),
    name: `Task ${project.tasks.length + 1}`,
    status: 'running',
    checkout: pooled?.path ? { state: 'setup', path: pooled.path, log: [`Updating the ready-made copy from ${project.gitUrl}`] } : { state: 'cloning', log: [`Updating from ${project.gitUrl}`], percent: 0 },
    sessionId: uuid(),
    sessionStarted: false,
    messages: [],
    draft: '',
    harness: harnessFor(project) === 'claude' ? undefined : harnessFor(project), // absent means Claude Code
    createdAt: Date.now(),
  })
  noteTaskCreated()
  const task = project.tasks[project.tasks.length - 1] // reactive proxy
  selectedId.value = task.id

  if (pooled?.path) adoptPooled(task, project, pooled.path, pooled.setup)
  else runClone(task, project.gitUrl)
  maintainPools(project) // replace the one just used
}

// ---- New-task pool ----

/** True while a pooled checkout is being made: one at a time, to limit the load of clones and installs. */
let poolPreparing = false
/** The entry being made now, so one given up on cannot clear the flag of the one that replaced it. */
let preparingId: string | undefined

/** How many ready-made checkouts a project should keep: the setting, within bounds. 0 (the default) means no pool. */
export const poolTarget = (p: Project) => Math.min(MAX_POOL_SIZE, Math.max(0, Math.floor(Number(p.poolSize) || 0)))

/** The pool's state for a button label: undefined when the project does not pool, else how many are ready and being made. */
export function poolCounts(p: Project): { ready: number; preparing: number } | undefined {
  if (!poolTarget(p)) return undefined
  const pool = p.pool ?? []
  return { ready: pool.filter((e) => e.state === 'ready').length, preparing: pool.filter((e) => e.state === 'preparing').length }
}

/** Removes a pooled checkout from the project and deletes its copy from disk (or stops it being made). Best effort. */
function discardPoolEntry(project: Project, entry: PoolEntry) {
  project.pool = (project.pool ?? []).filter((e) => e.id !== entry.id)
  if (entry.state === 'preparing') platform.cancelClone(entry.id).catch(() => {})
  if (entry.path) platform.removeCheckout(entry.path, true).catch(() => {})
}

/** The oldest usable ready-made checkout, taken out of the pool for a new task. */
function takePoolEntry(project: Project): PoolEntry | undefined {
  const entry = (project.pool ?? []).find((e) => e.state === 'ready' && e.path && Date.now() - e.createdAt < POOL_MAX_AGE_MS)
  if (entry) project.pool = project.pool!.filter((e) => e !== entry)
  return entry
}

/**
 * A pooled copy becomes a task's: pulled up to date, with dependencies reinstalled only if that brought in new commits.
 * Its dev-server port is only chosen now, as it is not kept for a copy that may never be used.
 */
function adoptPooled(task: Task, project: Project, path: string, setup: SetupResult | undefined) {
  const withPort = () => {
    platform.setupCheckout(task.id, path, assignedPorts(), 'port').then(
      (r) => finishSetup(task, path, { ...r, install: setup?.install, restored: setup?.restored ?? [], hidden: setup?.hidden ?? [], log: [...(setup?.log ?? []), ...r.log] }),
      (e) => finishSetup(task, path, setup, String(e?.message ?? e)),
    )
  }
  platform.updateCheckout(path, project.gitUrl, project.upstreamUrl ?? '').then(
    ({ changed }) => (changed ? beginSetup(task, path) : withPort()),
    withPort,
  )
}

/** Makes one pooled checkout in the background: clone, then install dependencies as for a task. */
function prepareForPool(project: Project) {
  const entry: PoolEntry = { id: newId('pool'), createdAt: Date.now(), state: 'preparing' }
  project.pool = [...(project.pool ?? []), entry]
  poolPreparing = true
  preparingId = entry.id
  const live = () => project.pool?.find((e) => e.id === entry.id) // the reactive entry; gone once discarded
  const finish = (setup: SetupResult | undefined, path: string) => {
    const e = live()
    if (!e) return void platform.removeCheckout(path, true).catch(() => {}) // discarded while being made
    e.setup = setup
    e.createdAt = Date.now()
    e.state = 'ready'
  }
  platform.cloneRepo(entry.id, project.gitUrl, project.upstreamUrl ?? '').then(
    (path) => {
      const e = live()
      if (!e) return void platform.removeCheckout(path, true).catch(() => {})
      e.path = path
      return platform.setupCheckout(entry.id, path, [], 'install', fastInstallFor(project), project.trusted === true).then(
        (r) => finish(r, path),
        (err) => finish({ log: [], restored: [], hidden: [], install: { command: '', ok: false, error: String(err?.message ?? err) } } as SetupResult, path),
      )
    },
    () => { const e = live(); if (e) project.pool = project.pool!.filter((x) => x.id !== e.id) }, // try again at the next check
  ).finally(() => {
    if (preparingId === entry.id) poolPreparing = false
    if (live()?.state === 'ready') maintainPools() // next one, if the pool is still short
  })
}

/**
 * Brings each project's pool to its configured size: expires copies older than two days, drops any beyond the size, and
 * starts making one more if short. Runs every minute, when settings change and when a pooled copy is used.
 */
export function maintainPools(only?: Project) {
  if (!leading()) return
  for (const p of only ? [only] : projects.value) {
    const target = poolTarget(p)
    for (const e of p.pool ?? []) if (e.state === 'ready' && Date.now() - e.createdAt >= POOL_MAX_AGE_MS) discardPoolEntry(p, e)
    let gaveUp = false // a project whose copy was stuck waits for the next check, so the others get their turn
    for (const e of p.pool ?? []) if (e.state === 'preparing' && Date.now() - e.createdAt >= POOL_PREPARE_TIMEOUT_MS) { discardPoolEntry(p, e); gaveUp = true; if (preparingId === e.id) poolPreparing = false }
    const pool = p.pool ?? []
    for (const e of pool.slice(target).reverse()) discardPoolEntry(p, e) // surplus: the newest go first
    if (target && !gaveUp && !poolPreparing && (p.pool?.length ?? 0) < target) prepareForPool(p)
    if (!p.pool?.length) delete p.pool
  }
}

/** Tasks whose clone the user cancelled by archiving; their clone's outcome is ignored. */
const cancelledClones = new Set<string>()

function runClone(task: Task, gitUrl: string, skipLargeFiles = false) {
  cancelledClones.delete(task.id)
  platform.cloneRepo(task.id, gitUrl, projectOf(task)?.upstreamUrl ?? '', skipLargeFiles).then(
    (path) => {
      if (!cancelledClones.delete(task.id)) return beginSetup(task, path)
      // Cancelled too late to stop it: the copy is not wanted.
      platform.removeCheckout(path, true).catch((e) => noteRemovalFailure(task, path, e))
    },
    (e) => {
      if (cancelledClones.delete(task.id)) return
      task.checkout = { state: 'error', error: String(e?.message ?? e), retryable: true }
      task.status = 'error'
    },
  )
}

/** Every dev-server port already given to a task (archived ones too, as they may be restored). */
const assignedPorts = () => projects.value.flatMap((p) => [...p.tasks.flatMap((t) => (t.devPort ? [t.devPort] : []))])

/** After cloning: install dependencies and, for a web app, get a port. The task stays usable if this fails. */
function beginSetup(task: Task, path: string) {
  task.checkout = { state: 'ready', path, installing: { log: [] } } // usable while the install runs
  task.status = 'idle'
  platform.setupCheckout(task.id, path, assignedPorts(), undefined, fastInstallFor(projectOf(task)), projectOf(task)?.trusted === true).then(
    (r) => finishSetup(task, path, r),
    (e) => finishSetup(task, path, undefined, String(e?.message ?? e)),
  )
}

function finishSetup(task: Task, path: string, r?: SetupResult, failure?: string) {
  if (!projectOf(task)) return // the task was deleted (a blank one is, when archived) while this ran: nothing to update
  task.setup = r
    ? { command: r.install?.command, error: (r.install && !r.install.ok ? r.install.error : undefined) ?? failure, portError: r.portError, log: r.log.slice(-200), framework: r.webApp?.framework, devCommands: r.devCommands, runCommands: r.runCommands?.length ? r.runCommands : undefined, restored: r.restored.length ? r.restored : undefined }
    : { error: failure }
  if (r?.devPort) task.devPort = r.devPort
  if (r?.webApp) noteWebApp()
  const alongside = task.checkout?.state === 'ready' // the user may already have started a run alongside the install
  task.checkout = { state: 'ready', path }
  if (!alongside) task.status = 'idle'
  void refreshRepoState(task)
  // A web app gets its dev server going: with the project's remembered command, or by asking for one (once per project).
  const project = projectOf(task)
  if (task.devPort && project && !task.archived) { // not for a task archived while it installed
    if (project.devCommand === undefined) task.awaitingDevCommand = true
    else if (project.devCommand) startDevServer(task)
  }
}

export function chooseType(task: Task, type: TaskTypeId) {
  task.type = type
  task.draft = taskTypeById(type).promptPrefix
  task.pickingIssue = type === 'fix-issue' || undefined
  task.pickingCiRun = type === 'fix-ci' || undefined
  task.pickingPullRequest = type === 'review-pr' || undefined
}

/** Free text typed straight into the type picker: the task becomes a plain prompt task with that text as its draft. */
export function startFreeText(task: Task, text: string) {
  task.type = 'prompt'
  task.draft = text
  task.pickingIssue = undefined
  task.pickingCiRun = undefined
  task.pickingPullRequest = undefined
}

/** The user emptied the prompt box: while nothing has been sent, the task goes back to choosing its type. */
export function emptiedPrompt(task: Task) {
  if (task.messages.length || task.queued?.length) return
  task.type = undefined
  task.draft = ''
  task.pickingIssue = undefined
  task.pickingCiRun = undefined
  task.pickingPullRequest = undefined
}

/** The prompt text that asks the agent to fix a ticket. Includes the URL so the agent can read the full discussion. */
export const issuePrompt = (prefix: string, issue: Pick<Issue, 'key' | 'title' | 'url'>) => `${prefix}${issue.key} ${issue.title}\n${issue.url}\n`

/** The user picked a ticket in the issue browser: put it in the prompt box (to review and send) and open the chat. */
export function pickIssue(task: Task, issue: Issue) {
  noteFeature('issue_picked')
  task.draft = issuePrompt(taskTypeById('fix-issue').promptPrefix, issue)
  task.pickingIssue = undefined
}

/** How a CI run is named to the agent: the workflow, where it ran, its title if different, and the link. */
function describeCiRun(run: CiRun) {
  const where = [run.branch ? `on branch ${run.branch}` : '', run.sha ? `at commit ${run.sha.slice(0, 7)}` : ''].filter(Boolean).join(' ')
  const title = run.title && run.title !== run.name ? `: ${run.title}` : ''
  return `"${run.name}"${where ? ` ${where}` : ''}${title}\n${run.url}\n`
}

/** The user ticked runs in the CI browser and asked to fix them: name them in the prompt box (to review and send) and open the chat. */
export function pickCiRuns(task: Task, runs: CiRun[]) {
  if (!runs.length) return
  const named = runs.length === 1 ? describeCiRun(runs[0])
    : `there are ${runs.length}, so please fix all of them.\n\n${runs.map((r) => `- ${describeCiRun(r).replace('\n', '\n  ')}`).join('')}`
  task.draft = `${taskTypeById('fix-ci').promptPrefix}${named}`
  task.pickingCiRun = undefined
}

/** The prompt text that asks the agent to review a pull request: it is named first, then the (configurable) instructions follow. */
export const pullRequestPrompt = (prefix: string, pr: Pick<PullRequest, 'key' | 'title' | 'url' | 'author'>, instructions: string) =>
  `${prefix}${pr.key} ${pr.title}${pr.author ? ` (by ${pr.author})` : ''}\n${pr.url}\n\n${instructions}\n\n${REVIEW_COMMENTS_FORMAT}\n`

/** The user picked a pull request: put the review request in the prompt box (to read and send) and open the chat. */
export function pickPullRequest(task: Task, pr: PullRequest) {
  task.draft = pullRequestPrompt(taskTypeById('review-pr').promptPrefix, pr, reviewPromptText())
  task.pullRequest = { url: pr.url, key: pr.key, title: pr.title, forge: pr.forge }
  task.reviewDraft = undefined
  task.pickingPullRequest = undefined
}

/** The user dropped one of the agent's proposed comments before filing. */
export function removeReviewComment(task: Task, index: number) {
  const d = task.reviewDraft
  if (!d || d.state) return // being filed, or already filed: what GitHub has no longer follows this list
  d.comments.splice(index, 1)
  d.error = undefined
}

/**
 * Files the proposed comments as a pending review on the task's pull request. Nothing is visible to anyone else until
 * the user submits it on GitHub, where each comment can still be edited or deleted. Failures are kept on the draft.
 */
export async function fileReviewDraft(task: Task): Promise<void> {
  const d = task.reviewDraft
  const pr = task.pullRequest
  if (!d || !pr || d.state === 'filing' || (!d.comments.length && !d.summary)) return
  d.state = 'filing'
  d.error = undefined
  try {
    const result = await platform.createDraftReview({ url: pr.url, summary: d.summary, comments: d.comments.map((c) => ({ ...c })) })
    // A newer reply may have replaced the draft while this was in flight.
    if (task.reviewDraft !== d) return
    d.result = result
    d.state = 'filed'
  } catch (e: any) {
    if (task.reviewDraft !== d) return
    d.state = undefined
    d.error = String(e?.message ?? e)
  }
}

/** The user backed out of the issue, CI or pull request browser: back to choosing the task type. */
export function cancelPicker(task: Task) {
  task.pickingIssue = undefined
  task.pickingCiRun = undefined
  task.pickingPullRequest = undefined
  task.type = undefined
  task.draft = ''
}

// ---- Archiving ----

/** Set when archiving needs the user's confirmation (unsaved work found, or the check failed). */
export interface ArchiveRequest {
  taskId: string
  state?: RepoState
  error?: string
  /** How the task is being archived, for the usage statistics: the Done button, or the archive action. */
  via?: ArchiveVia
}

type ArchiveVia = 'done' | 'archive'
export const archiveRequest = ref<ArchiveRequest | null>(null)
export const archiveRequestTask = computed(() => (archiveRequest.value ? findTask(archiveRequest.value.taskId) : undefined))

let archiveCheckInFlight = false

/** Archives a task, first checking its checkout for work that exists nowhere else. */
export async function requestArchive(task: Task, via: ArchiveVia = 'archive') {
  const cloningNow = task.checkout?.state === 'cloning'
  if (archiveCheckInFlight || task.archived || (isBusy(task) && !cloningNow)) return
  if (cloningNow) {
    // Nothing exists yet but a half-made copy: stop the clone, then archive (which deletes a blank task).
    cancelledClones.add(task.id)
    platform.cancelClone(task.id).catch(() => {})
    task.checkout = { state: 'removed' } // a re-cloning archived task goes back to having no copy
    task.status = 'idle'
    return archive(task, false, false, via)
  }
  if (task.checkout?.state !== 'ready') return archive(task, false, false, via) // nothing on disk to lose
  archiveCheckInFlight = true
  try {
    const state = await platform.getRepoState(task.checkout.path)
    if (state.uncommitted || state.unpushed || state.stashes) archiveRequest.value = { taskId: task.id, state, via }
    else await archive(task, true, false, via) // nothing unsaved, so the working copy goes too
  } catch (e: any) {
    // If we can't tell, ask rather than silently assuming it's safe.
    archiveRequest.value = { taskId: task.id, error: String(e?.message ?? e), via }
  } finally {
    archiveCheckInFlight = false
  }
}

/** Archives after the warning; `deleteCopy` is the user's choice about the working copy. */
export async function confirmArchive(deleteCopy = false) {
  const task = archiveRequestTask.value
  const via = archiveRequest.value?.via
  archiveRequest.value = null
  if (task) await archive(task, deleteCopy, true, via) // the user saw the warning
}

export function cancelArchive() {
  archiveRequest.value = null
}

/** Working-copy deletions still running in the background after their task was archived. */
const pendingRemovals = new Map<string, Promise<void>>()

export function unarchive(task: Task) {
  noteFeature('task_unarchived')
  task.archived = false
  // Archiving may have deleted the working copy; bring it back so the task can be used again.
  const project = projectOf(task)
  const pending = pendingRemovals.get(task.id)
  if (pending) {
    // The delete is still running: wait for it, then re-clone only if the copy actually went.
    pending.then(() => {
      if (!task.archived && task.checkout?.state === 'removed' && project) recloneRemoved(task, project.gitUrl)
    })
    return
  }
  if (task.checkout?.state === 'removed' && project) recloneRemoved(task, project.gitUrl)
}

/** Runs a failed clone again, optionally leaving Git LFS files undownloaded. */
export function retryClone(task: Task, skipLargeFiles = false) {
  const project = projectOf(task)
  if (!project || task.archived || task.checkout?.state !== 'error' || !task.checkout.retryable) return
  recloneRemoved(task, project.gitUrl, skipLargeFiles)
}

function recloneRemoved(task: Task, gitUrl: string, skipLargeFiles = false) {
  task.checkout = { state: 'cloning', log: [`Updating from ${gitUrl}`], percent: 0 }
  task.status = 'running'
  runClone(task, gitUrl, skipLargeFiles)
}

/** Deletes the working copy without holding up the UI. A failure is shown to the user. */
function removeCopyInBackground(task: Task, path: string, force: boolean) {
  const done = platform
    .removeCheckout(path, force)
    .then(() => { task.checkout = { state: 'removed' }; dismissRemovalFailure(task.id) })
    .catch((e) => noteRemovalFailure(task, path, e)) // the copy is kept: nothing is lost
    .finally(() => { pendingRemovals.delete(task.id) })
  pendingRemovals.set(task.id, done)
}

async function archive(task: Task, deleteCopy: boolean, force = false, via: ArchiveVia = 'archive') {
  stopDevServer(task)
  stopRunCommand(task)
  const copy = deleteCopy && task.checkout?.state === 'ready' ? task.checkout.path : undefined
  // Archive straight away; the (slow) working-copy delete carries on behind the scenes.
  if (selectedId.value === task.id) selectedId.value = undefined
  if (task.messages.length === 0) {
    // A blank session has nothing worth keeping, so drop it rather than clutter the archive.
    for (const p of projects.value) p.tasks = p.tasks.filter((t) => t.id !== task.id)
  } else {
    task.archived = true
    trimArchived(task)
    // Only counts, no names: how it ended, how many prompts the user sent, and how long the task lived.
    noteArchived(via, task.messages.filter((m) => m.kind === 'user').length, task.createdAt === undefined ? undefined : (Date.now() - task.createdAt) / 60_000)
  }
  if (copy) removeCopyInBackground(task, copy, force)
}

type ApprovalItem = Extract<Task['messages'][number], { kind: 'approval' }>

/** Answers a pending permission request: allow once, allow for the rest of the task, or deny. For an agent's question, `{ answers }` carries the user's choices. */
export function respondApproval(task: Task, item: ApprovalItem, mode: 'once' | 'task' | 'deny' | { answers: Record<string, string> }) {
  if (item.state !== 'pending') return
  const answers = typeof mode === 'object' ? mode.answers : undefined
  item.state = mode === 'deny' ? 'denied' : 'allowed'
  if (answers) item.answers = answers
  if (mode === 'task') {
    item.remembered = true
    task.allowedActions = [...new Set([...(task.allowedActions ?? []), item.key])]
  }
  // The agent carries on once every outstanding question is answered.
  if (!task.messages.some((m) => m.kind === 'approval' && m.state === 'pending')) task.status = 'running'
  platform
    .respondApproval(item.id, mode === 'deny' ? { allow: false, message: 'The user declined this action.' } : { allow: true, remember: mode === 'task', answers })
    .catch(() => { item.state = 'cancelled' }) // the run had already ended
}

/** The "Check progress" button: asks a small side run what the agent is up to. The agent itself is not disturbed. */
export function askProgress(task: Task) {
  if (!isBusy(task) || task.messages.some((m) => m.kind === 'note' && m.pending)) return
  task.messages.push({ kind: 'note', label: 'Progress', text: '', pending: true })
  const note = task.messages[task.messages.length - 1] as Extract<Task['messages'][number], { kind: 'note' }>
  const now = Date.now()
  platform
    .askProgress({ context: progressContext(task, now), elapsedSeconds: task.runStartedAt ? (now - task.runStartedAt) / 1000 : 0, harness: harnessFor(projects.value.find((p) => p.tasks.includes(task))) })
    .then((r) => { if (note.pending) note.text = r.answer }, (e) => { if (note.pending) note.text = `Could not check progress: ${String(e?.message ?? e)}` })
    .finally(() => { note.pending = false })
}

/** The "Interrupt" button: stops the running agent. Its exit arrives as a `process_exit` event, which frees the task up again. */
export function interruptTask(task: Task) {
  if (!isBusy(task)) return
  platform.interruptAgent(task.id).catch((e) => task.messages.push({ kind: 'error', text: `Could not interrupt: ${String(e?.message ?? e)}` }))
}

/** The prompt text with the files attached to it listed by path, which is how every coding agent gets to read them. */
export function withAttachments(text: string, files: { path: string; inline?: boolean }[] | undefined): string {
  if (!files?.length) return text
  const list = files.map((f) => `- ${f.path}${f.inline ? ' (image, attached to this message)' : ''}`).join('\n')
  return `${text}${text ? '\n\n' : ''}Attached files (in the working copy; read them as needed):\n${list}`
}

/** Saves a pasted or dropped file in the checkout and adds it to the message being written. */
export async function attachFile(task: Task, file: File) {
  if (task.checkout?.state !== 'ready') return
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  try {
    const saved = await platform.attachFile({ cwd: task.checkout.path, name: file.name || (file.type.startsWith('image/') ? 'image.' + (file.type.split('/')[1] || 'png') : 'file'), data: btoa(bin) })
    // An image the agent can take as part of the message goes that way; any other file is only given by path.
    const inline = capabilitiesOf(task).images && !!inlineImageType(saved.name, saved.size)
    ;(task.attachments ??= []).push({ name: saved.name, path: saved.path, ...(inline ? { inline } : {}) })
  } catch (e) {
    task.messages.push({ kind: 'error', text: `Could not attach ${file.name || 'the file'}: ${String((e as Error)?.message ?? e)}` })
  }
}

export function removeAttachment(task: Task, path: string) {
  task.attachments = task.attachments?.filter((a) => a.path !== path)
  if (!task.attachments?.length) task.attachments = undefined
}

export function sendPrompt(task: Task) {
  if ((!task.draft.trim() && !task.attachments?.length) || task.checkout?.state !== 'ready') return
  const text = withAttachments(task.draft.trim(), task.attachments)
  const images = task.attachments?.filter((a) => a.inline).map((a) => a.path)
  task.draft = ''
  task.attachments = undefined
  // While the agent is busy the message waits its turn.
  if (isBusy(task) || task.queued?.length) (task.queued ??= []).push({ id: uuid(), text, ...(images?.length ? { images } : {}) })
  else dispatchPrompt(task, text, false, images)
  // Not left to the usual short delay: a window that dies just after sending would come back with the prompt still in the box
  // and no sign that it was sent, while the agent carries on regardless.
  saveNow()
}

/** Withdraws a queued message before it is sent. */
export function cancelQueued(task: Task, id: string) {
  if (!task.queued) return
  task.queued = task.queued.filter((q) => q.id !== id)
  if (!task.queued.length) task.queued = undefined
}

/**
 * The "Force send now" button: gives a queued message to the agent without waiting for it to finish. Where the agent
 * cannot take a message mid-run, it is interrupted and the message goes next.
 */
export async function forceSend(task: Task, id: string) {
  const message = task.queued?.find((q) => q.id === id)
  if (!message || task.checkout?.state !== 'ready') return
  cancelQueued(task, id) // taken out at once, so that nothing else sends it meanwhile
  const { text, images } = message
  if (!isBusy(task)) return dispatchPrompt(task, text, false, images)
  const run = task.runStartedAt
  const project = projects.value.find((p) => p.tasks.includes(task))
  const taken = await platform.steerAgent(promptRequest(task, project, text, images)).catch(() => false)
  if (taken) task.messages.push({ kind: 'user', text, ...(images?.length ? { images } : {}) })
  else if (!isBusy(task)) dispatchPrompt(task, text, false, images)
  else {
    ;(task.queued ??= []).unshift(message)
    if (task.runStartedAt === run) interruptTask(task) // its exit sends the head of the queue
  }
  saveNow()
}

/**
 * Once the agent is free, sends the next queued message. A failed run holds the queue back: the user decides what to
 * do, by cancelling the messages or sending them anyway (`releaseQueue`).
 */
function sendNextQueued(task: Task, afterFailure = false) {
  if (!task.queued?.length || isBusy(task) || (task.status === 'error' && !afterFailure) || task.checkout?.state !== 'ready') return
  const next = task.queued.shift()!
  if (!task.queued.length) task.queued = undefined
  dispatchPrompt(task, next.text, false, next.images)
}

/** The "Send now" button on a queue held back by a failed run: sends the next message, and the rest follow as usual. */
export function releaseQueue(task: Task) {
  if (queueHeld(task)) sendNextQueued(task, true)
}

/** The Upload button: sends the (configurable) upload prompt, leaving whatever is in the prompt box alone. */
export function uploadTask(project: Project, task: Task) {
  if (isBusy(task) || task.checkout?.state !== 'ready') return
  noteContribute()
  dispatchPrompt(task, uploadPromptFor(project), true)
}

/**
 * The Engage pane: a separate, read-only agent session in the task's checkout, for learning from the change (review,
 * quizzes, justifying decisions) rather than for doing work. It has its own conversation, shaped like a task so the
 * same events and transcript apply, and it never touches the task's own conversation.
 */
export function engageTask(task: Task): Task {
  // Read back through `task` (a reactive proxy): the plain object assigned here would not be tracked.
  task.engage ??= {
    id: `engage-${task.id}`,
    name: 'Engage',
    status: 'idle',
    checkout: task.checkout,
    sessionId: uuid(),
    sessionStarted: false,
    messages: [],
    draft: '',
  }
  return task.engage
}

/** Completes the current Engage conversation: it is kept (to resume later) and the pane starts afresh. */
export function finishEngage(task: Task) {
  const e = task.engage
  if (!e || isBusy(e)) return
  task.engage = undefined
  if (e.messages.length) (task.engagements ??= []).push(e)
}

/** Brings a finished Engage conversation back, continuing its session. Only offered while the current one is empty. */
export function resumeEngage(task: Task, index: number) {
  const past = task.engagements?.[index]
  if (!past || (task.engage?.messages.length)) return
  task.engagements!.splice(index, 1)
  task.engage = past
}

export function sendEngage(project: Project, task: Task, text?: string) {
  const e = engageTask(task)
  const prompt = (text ?? e.draft).trim()
  if (!prompt || isBusy(e) || task.checkout?.state !== 'ready') return
  if (text === undefined) e.draft = ''
  noteEngage(!e.messages.length)
  e.checkout = task.checkout // the checkout may have been re-made since
  if (!e.messages.length) e.name = ENGAGE_STARTERS.find((s) => starterPrompt(s) === prompt)?.label ?? provisionalTitle(prompt) // its name when offered for resuming (the agent's own title for the chat is no use for that)
  e.messages.push({ kind: 'user', text: prompt })
  e.status = 'running'
  e.reportedState = undefined
  clearBackground(e)
  e.runStartedAt = e.lastAt = Date.now()
  // Engage always runs on Claude, so a choice made for a task of another agent does not apply.
  const ai = aiForTask(harnessOf(task) === 'claude' ? task : {}, project)
  e.runModel = ai.model
  e.runEffort = ai.effort
  sending.add(e.id)
  beginRun(e.id)
  platform
    .sendPrompt({ taskId: e.id, cwd: task.checkout.path, sessionId: e.sessionId, resume: e.sessionStarted, prompt, readOnly: true, extraInstructions: engageInstructions(), model: ai.model || undefined, effort: ai.effort || undefined })
    .catch((err) => fail(e, String(err?.message ?? err)))
    .finally(() => sending.delete(e.id))
}

// ---- Done: archive once CI has passed for the pushed commit ----

const finishBusy = new Set<string>()
const finishNextCheck = new Map<string, number>()

/** "Done": once the upload has finished and its commit has passed CI (or has no CI), the task is archived. */
export function markDone(task: Task) {
  if (!task.uploaded || task.finish || task.archived) return
  task.finish = { startedAt: Date.now(), mode: doneWhenFor(projectOf(task)) }
  task.finishError = undefined
  task.finishErrorUrl = undefined
  task.finishCiFailed = undefined
  task.finishFailedSha = undefined
  task.finishFailedName = undefined
  finishNextCheck.delete(task.id)
  void advanceFinish(task)
}

export function cancelFinish(task: Task) {
  task.finish = undefined
}

function abandonFinish(task: Task, why: string, ci?: { url?: string; name?: string }) {
  task.finishFailedName = ci?.name
  task.finishFailedSha = ci ? task.finish?.sha : undefined
  task.finish = undefined
  task.finishErrorUrl = ci?.url
  task.finishCiFailed = ci ? true : undefined
  task.uploaded = undefined // back to "Upload", so the work can be tried again
  task.finishError = why
}

/** One step of waiting for every task in the task's project. Safe to call often. */
function advanceFinish(task: Task) {
  const project = projectOf(task)
  if (project) void advanceFinishes(project)
}

const finishProjectBusy = new Set<string>()

/**
 * One step of waiting for a project's tasks that are due a check: find each one's pushed commit (locally), then ask CI
 * about all of those commits in a single request, and archive, give up on or keep waiting for each. Safe to call often.
 */
async function advanceFinishes(project: Project) {
  if (finishProjectBusy.has(project.id)) return
  const due = project.tasks.filter((t) => t.finish && !t.archived && !isBusy(t) && t.checkout?.state === 'ready' && !finishBusy.has(t.id) && Date.now() >= (finishNextCheck.get(t.id) ?? 0))
  if (!due.length) return
  const timing = loadFinishTiming()
  finishProjectBusy.add(project.id)
  for (const t of due) finishBusy.add(t.id)
  const retryLater = (t: Task, f: NonNullable<Task['finish']>, e: any) => {
    if (t.finish === f) f.note = `could not check CI (${String(e?.message ?? e)}); will retry`
    finishNextCheck.set(t.id, Date.now() + timing.pollMs)
  }
  try {
    const waiting: { task: Task; f: NonNullable<Task['finish']>; sha: string }[] = []
    for (const task of due) {
      const f = task.finish!
      try {
        if (!f.sha && task.checkout?.state === 'ready') {
          const state = await platform.getRepoState(task.checkout.path, gitTargetFor(project))
          if (task.finish !== f) continue // cancelled meanwhile
          if (state.uncommitted || state.unpushed) { abandonFinish(task, 'Not archived: some work is still uncommitted or unpushed.'); continue }
          if (!state.head) { abandonFinish(task, 'Not archived: could not tell which commit was pushed.'); continue }
          f.sha = state.head
          f.shaSeenAt = Date.now()
        }
        if (f.sha) waiting.push({ task, f, sha: f.sha })
      } catch (e) { retryLater(task, f, e) }
    }
    if (!waiting.length) return
    const mode = doneWhenFor(project)
    for (const w of waiting) w.f.mode = mode
    if (mode !== 'ci') {
      await advanceNonCi(project, mode, waiting, timing.pollMs, retryLater)
      return
    }
    let results: Record<string, CommitCi>
    try {
      results = await platform.getCommitsCi({ ciUrl: project.gitUrl, shas: [...new Set(waiting.map((w) => w.sha))] })
    } catch (e) {
      for (const w of waiting) retryLater(w.task, w.f, e)
      return
    }
    for (const { task, f, sha } of waiting) {
      if (task.finish !== f) continue
      const ci = results[sha]
      if (!ci) { retryLater(task, f, new Error('no answer for this commit')); continue }
      const short = sha.slice(0, 7)
      const decision = decideFinish(ci, Date.now() - (f.shaSeenAt ?? Date.now()), timing)
      if (decision === 'fail') { abandonFinish(task, `Not archived: CI failed on ${short}${ci.failedName ? ` (${ci.failedName})` : ''}.`, { url: ci.failedUrl, name: ci.failedName }); continue }
      if (decision === 'archive') {
        await finishNow(task)
        continue
      }
      f.pendingRuns = ci.pendingRuns
      f.note = ci.state === 'none' ? `checking whether CI starts for ${short}…` : `waiting for CI on ${short}…`
      finishNextCheck.set(task.id, Date.now() + (ci.authenticated === false ? Math.max(timing.pollMs, DEFAULT_POLL.anonymousFinishPollMs) : timing.pollMs))
    }
  } finally {
    for (const t of due) finishBusy.delete(t.id)
    finishProjectBusy.delete(project.id)
  }
}

/** Archives a task whose Done condition has been met. */
async function finishNow(task: Task) {
  task.finish = undefined
  task.uploaded = undefined
  finishNextCheck.delete(task.id)
  await requestArchive(task, 'done')
}

/**
 * The "pull request created" and "merged" ways of being Done, for tasks whose pushed commit is known. A pull request is
 * looked up on the forge (in the upstream repository when there is one); being merged is read from the checkout against
 * the target branch, after bringing the project's shared history up to date (at most once a minute).
 */
async function advanceNonCi(
  project: Project,
  mode: 'merged' | 'pr',
  waiting: { task: Task; f: NonNullable<Task['finish']>; sha: string }[],
  pollMs: number,
  retryLater: (t: Task, f: NonNullable<Task['finish']>, e: any) => void,
) {
  const next = (t: Task) => finishNextCheck.set(t.id, Date.now() + pollMs)
  if (mode === 'pr') {
    let prs: Record<string, { url: string; number: number } | null>
    try {
      prs = await platform.getCommitsPrs({ prUrl: project.upstreamUrl || project.gitUrl, shas: [...new Set(waiting.map((w) => w.sha))] })
    } catch (e) {
      for (const w of waiting) retryLater(w.task, w.f, e)
      return
    }
    for (const { task, f, sha } of waiting) {
      if (task.finish !== f) continue
      if (prs[sha]) { await finishNow(task); continue }
      f.note = `waiting for a pull request for ${sha.slice(0, 7)}…`
      next(task)
    }
    return
  }
  await platform.refreshPlanet(project.gitUrl, 1, project.upstreamUrl ?? '').catch(() => false) // offline: judge by what was last fetched
  for (const { task, f, sha } of waiting) {
    if (task.finish !== f || task.checkout?.state !== 'ready') continue
    try {
      const state = await platform.getRepoState(task.checkout.path, gitTargetFor(project), true) // fetch first: the checkout's copy of upstream is only as fresh as its last fetch
      if (task.finish !== f) continue
      if (state.merged) { await finishNow(task); continue }
      f.note = `waiting for ${sha.slice(0, 7)} to be merged…`
      next(task)
    } catch (e) { retryLater(task, f, e) }
  }
}

const recoverNextCheck = new Map<string, number>()
const recoverBusy = new Set<string>()
const RECOVER_POLL_MS = 60_000

/**
 * Tasks whose Done was abandoned for failing CI are archived after all if the default branch has since moved on to a
 * commit that includes the failed one and passes CI (fixed upstream, or the run was just flaky). One request per project
 * covers all of its failed tasks.
 */
async function recoverFromCiFailures(project: Project) {
  const failed = project.tasks.filter((t) => t.finishCiFailed && !t.finish && !t.archived && !isBusy(t) && t.checkout?.state === 'ready')
  if (!failed.length || recoverBusy.has(project.id) || Date.now() < (recoverNextCheck.get(project.id) ?? 0)) return
  recoverBusy.add(project.id)
  recoverNextCheck.set(project.id, Date.now() + RECOVER_POLL_MS)
  try {
    for (const t of failed) {
      if (t.finishFailedSha || t.checkout?.state !== 'ready') continue
      // Tasks that failed before the commit was recorded: the checkout's HEAD is what was pushed, if nothing has changed since.
      const state = await platform.getRepoState(t.checkout.path).catch(() => undefined)
      if (state && !state.uncommitted && !state.unpushed && state.head) t.finishFailedSha = state.head
    }
    const shas = [...new Set(failed.map((t) => t.finishFailedSha).filter((s): s is string => !!s))]
    const result = shas.length ? await platform.getDefaultBranchCi({ ciUrl: project.gitUrl, shas }) : undefined
    if (!result) return
    // Without a login the API allows very few requests an hour, and the status poll shares them.
    if (result.authenticated === false) recoverNextCheck.set(project.id, Date.now() + DEFAULT_POLL.anonymousMinMs)
    for (const t of failed) {
      if (!t.finishFailedSha || !result.contained.includes(t.finishFailedSha)) continue
      if (!t.finishCiFailed || t.finish || t.archived || isBusy(t)) continue // the user moved on meanwhile
      t.finishError = undefined
      t.finishErrorUrl = undefined
      t.finishCiFailed = undefined
      t.finishFailedSha = undefined
      await requestArchive(t)
    }
  } catch { /* offline or rate limited: try again next time */ } finally {
    recoverBusy.delete(project.id)
  }
}

/** Asks the agent to fix the CI failure that stopped the task being archived, naming the run and commit concerned. */
export function autoFixCi(task: Task) {
  if (!task.finishCiFailed || task.checkout?.state !== 'ready') return
  const runId = task.finishErrorUrl?.match(/\/(?:runs|pipelines|jobs)\/(\d+)/)?.[1]
  const what = [
    task.finishFailedName ? `"${task.finishFailedName}"` : 'a CI check',
    runId ? `(run ID ${runId})` : '',
    task.finishFailedSha ? `on commit ${task.finishFailedSha}` : '',
  ].filter(Boolean).join(' ')
  const text = `CI failed: ${what}.${task.finishErrorUrl ? ` Details: ${task.finishErrorUrl}` : ''}\nPlease investigate this failure, fix it, and push the fix.`
  if (isBusy(task) || task.queued?.length) (task.queued ??= []).push({ id: uuid(), text })
  else dispatchPrompt(task, text)
}

/** Sends the task's last prompt again, leaving whatever is in the prompt box alone. */
export function resendLastPrompt(task: Task) {
  if (!canResend(task)) return
  const last = [...task.messages].reverse().find((m) => m.kind === 'user')
  if (last?.kind === 'user') dispatchPrompt(task, last.text, false, last.images)
}

/** Appended (to what the agent receives, not the transcript) while the app is still installing dependencies in the checkout. */
const INSTALLING_NOTE = '[Note from the app: the project\'s dependencies (npm ci or similar) are being installed in this checkout right now, in the background. Do not run the install yourself; node_modules may be incomplete until it finishes.]'

/** What the host is told in order to give this task's agent a prompt. */
function promptRequest(task: Task, project: Project | undefined, prompt: string, images?: string[]) {
  const ai = aiForTask(task, project)
  return { harness: task.harness, taskId: task.id, cwd: (task.checkout as { path: string }).path, sessionId: task.sessionId, resume: task.sessionStarted, prompt, ...(images?.length ? { images } : {}), allowRules: task.allowedActions, devPort: task.devPort, named: !!task.title && !task.titleProvisional, extraInstructions: instructionsFor(project) || undefined, verification: verificationFor(), model: ai.model || undefined, effort: ai.effort || undefined }
}

function dispatchPrompt(task: Task, text: string, isUpload = false, images?: string[]) {
  const project = projects.value.find((p) => p.tasks.includes(task))
  if (task.checkout?.state !== 'ready') return
  task.messages.push({ kind: 'user', text, ...(images?.length ? { images } : {}) })
  const installing = task.checkout.installing
  // Any new prompt ends a pending "Done"; only the Upload prompt itself turns the button into "Done".
  task.uploaded = isUpload || undefined
  task.finish = undefined
  task.finishError = undefined
  task.finishFailedSha = undefined
  task.finishFailedName = undefined
  task.finishCiFailed = undefined // a stale CI failure would keep the red cross over the running icon
  // Until the agent supplies a proper title/description, derive them from the first prompt.
  if (!task.description || task.manualEdit) {
    task.manualEdit = undefined
    task.title = provisionalTitle(text)
    task.titleProvisional = true
    task.description = text.length > 400 ? text.slice(0, 400).trimEnd() + '…' : text
  }
  task.reportedState = undefined
  task.effortEstimate = undefined
  task.suggestion = undefined
  clearBackground(task) // the new run replaces any process still around, whose exit is then not reported
  const ai = aiForTask(task, project)
  task.runModel = ai.model
  task.runEffort = ai.effort
  task.status = 'running'
  task.runStartedAt = Date.now()
  sending.add(task.id)
  beginRun(task.id)
  platform
    .sendPrompt(promptRequest(task, project, installing ? `${text}\n\n${INSTALLING_NOTE}` : text, images))
    .catch((e) => fail(task, String(e?.message ?? e)))
    .finally(() => sending.delete(task.id))
}

// ---- Usage (5-hour / 7-day allowance) ----

/** Account-wide usage readings and the dollars-to-points calibration. See usage.ts. */
export const usage = ref<UsageState>(emptyUsage())

/** Runs in progress, to tell the calibration which runs it can learn from. */
const activeRuns = new Map<string, { lastReading?: UsageWindow; overlapped: boolean }>()

function beginRun(taskId: string) {
  // If anything else is running, the meter moves for more than one reason: neither run is a clean measurement.
  const overlapped = activeRuns.size > 0
  for (const run of activeRuns.values()) run.overlapped = true
  activeRuns.set(taskId, { overlapped })
}

let refreshingModelWeeks = false
/**
 * A run's own events say nothing about one-model weekly limits or usage credits, so ask again after one, if the account
 * has either. Only those are taken from the answer: the run has already reported the other windows, more finely.
 */
function refreshModelWeeks() {
  if (!(usage.value.modelWeeks || usage.value.extraUsage) || !platform.probeUsage || refreshingModelWeeks) return
  refreshingModelWeeks = true
  platform.probeUsage('claude').then((events) => {
    for (const ev of events) {
      const reading = ev.type === 'quota' ? readingFromEvent(ev, Date.now()) : undefined
      if (reading) recordReading(usage.value, { modelWeeks: reading.modelWeeks, extraUsage: reading.extraUsage })
    }
  }).catch(() => { /* keep the last reading */ }).finally(() => { refreshingModelWeeks = false })
}

/** Where surprises about the prompt cache go. Set only in dogfood mode (see dogfood.ts), so nobody else records any. */
export const cacheWatch: { report?: (anomaly: CacheAnomaly) => void } = {}

function handleAgentEvent(taskId: string, ev: AgentEvent) {
  if (!leading()) return // the leader reads them, and this client gets what it makes of them
  const type = ev?.type
  if (ev?.type === 'quota') {
    // Account-wide, so it is handled even if the task it arrived on is gone.
    const reading = readingFromEvent(ev, Date.now())
    if (reading) {
      recordReading(usage.value, reading)
      const run = activeRuns.get(taskId)
      if (run && reading.fiveHour) run.lastReading = reading.fiveHour
    }
    return
  }
  if (ev?.type === 'allowance') { recordAllowance(usage.value, ev, Date.now()); return }
  const task = findTask(taskId)
  if (!task) return
  if (ev.type === 'dev_server') {
    task.devServer = { status: ev.status, code: ev.code, log: Array.isArray(ev.log) ? ev.log : [] }
    return
  }
  if (ev.type === 'run_command') {
    task.run = { status: ev.status, code: ev.code, log: Array.isArray(ev.log) ? ev.log : [] }
    return
  }
  if (type === 'remote_updated') return task.id.startsWith('engage-') ? undefined : noteRemoteUpdated(task, (ev as { superseded?: boolean }).superseded === true)
  if (ev.type === 'session') noteInit(ev)
  if (ev.type === 'cache' && cacheWatch.report) {
    const anomaly = cacheAnomaly(task, ev, Date.now())
    if (anomaly) cacheWatch.report(anomaly)
  }
  applyAgentEvent(task, ev)
  if (type === 'result' || type === 'process_exit') {
    const last = task.messages[task.messages.length - 1]
    if (last?.kind === 'error' && needsSignIn(last.text)) runSignIn.value = { harness: harnessOf(task), signedOut: true }
    else if (ev.type === 'result' && ev.ok) runSignIn.value = { harness: harnessOf(task), signedOut: false }
  }
  // The agent has stopped and the user is wanted again (not when a queued message will keep it going, or after a deliberate interrupt).
  if ((type === 'result' || type === 'approval_request') && !task.queued?.length) playFinishSound()
  if (type === 'result') {
    const last = task.messages[task.messages.length - 1]
    const run = activeRuns.get(taskId)
    if (last?.kind === 'summary' && (task.harness ?? 'claude') === 'claude' && last.costUsd > 0) usage.value.spendUsd = (usage.value.spendUsd ?? 0) + last.costUsd
    if (last?.kind === 'summary' && run) finishRun(usage.value, { costUsd: last.costUsd, lastReading: run.lastReading, overlapped: run.overlapped })
    if ((task.harness ?? 'claude') === 'claude') refreshModelWeeks()
  }
  if (type === 'process_exit' || type === 'result') activeRuns.delete(taskId)
  if (task.id.startsWith('engage-')) task.lastAt = Date.now() // the latest message, for telling earlier engagements apart
  if ((type === 'process_exit' || type === 'result') && !task.id.startsWith('engage-')) { void refreshRepoState(task); void advanceFinish(task) }
  if (type === 'process_exit' && !task.id.startsWith('engage-')) sendNextQueued(task)
}

// Git reports each phase 0-100% separately. Map phases onto one overall scale; the data transfer
// dominates. These ranges are a rough guess, so the result is only an estimate.
const PHASE_RANGES: Record<string, [number, number]> = {
  'Counting objects': [0, 4],
  'Compressing objects': [4, 10],
  'Receiving objects': [10, 70],
  'Resolving deltas': [70, 85],
  'Updating files': [85, 100],
  'Filtering content': [85, 100], // Git LFS downloading, while the files are written out
  'Downloading LFS objects': [10, 95], // into the planet: most of the time, for a repository with large files
}
const PHASE_LINE = /^(?:remote: )?(Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files|Filtering content|Downloading LFS objects):\s+(\d+)%/

function estimatePercent(line: string): number | undefined {
  const m = PHASE_LINE.exec(line)
  if (!m) return undefined
  const [lo, hi] = PHASE_RANGES[m[1]]
  return lo + ((hi - lo) * Number(m[2])) / 100
}

/** Appends a git progress line, replacing the previous one if it's the same phase (e.g. "Receiving objects"). */
function handleCloneProgress(taskId: string, line: string) {
  if (!leading()) return
  const task = findTask(taskId)
  const installLog = task?.checkout?.state === 'ready' ? task.checkout.installing?.log : task?.checkout?.state === 'setup' ? task.checkout.log : undefined
  if (installLog) {
    // Install output: keep the most recent lines.
    const log = installLog
    log.push(line)
    if (log.length > 200) log.splice(0, log.length - 200)
    return
  }
  if (task?.checkout?.state !== 'cloning') return
  const est = estimatePercent(line)
  if (est !== undefined) task.checkout.percent = Math.max(task.checkout.percent, Math.round(est)) // never go backwards
  const log = task.checkout.log
  const phase = (l: string) => l.replace(/\s*\d+%.*$/, '') // "Receiving objects:  45% (…)" -> "Receiving objects:"
  if (log.length > 1 && phase(log[log.length - 1]) === phase(line)) log[log.length - 1] = line
  else log.push(line)
}

platform.onCloneProgress(handleCloneProgress)
platform.onAgentEvent(handleAgentEvent)

/**
 * The browser's event stream can drop (the dev server restarting is enough), and anything sent meanwhile is gone.
 * When it comes back, a task that still looks busy but has no agent running will never hear from it again.
 */
/** Tasks whose prompt is on its way to the host: the agent may not be listed as running until that call returns. */
const sending = new Set<string>()

/** Dev servers outlive a page reload (or die with a restarted backend): believe the host about which are running. */
function applyDevServers(running: string[]) {
  for (const p of projects.value) {
    for (const task of p.tasks) {
      if (running.includes(task.id)) { if (task.devServer?.status !== 'running') task.devServer = { status: 'running', log: task.devServer?.log ?? [] } }
      else if (devServerLive(task)) task.devServer = { status: 'stopped', log: task.devServer?.log ?? [] }
    }
  }
}
/** The host's latest list. It can arrive before the saved state has loaded, so it is applied again once it has. */
let reportedDevServers: string[] | undefined

/** Like dev servers, a run command can outlive a page reload: believe the host about which are still going. */
function applyRuns(running: string[]) {
  for (const p of projects.value) {
    for (const task of p.tasks) {
      if (running.includes(task.id)) { if (!runLive(task)) task.run = { status: 'running', log: task.run?.log ?? [] } }
      else if (runLive(task)) task.run = { status: 'stopped', log: task.run?.log ?? [] }
    }
  }
}
let reportedRuns: string[] | undefined

export function syncAgents(running: string[], runningDevServers: string[] = [], runningRuns: string[] = []) {
  if (!leading()) return
  reportedDevServers = runningDevServers
  reportedRuns = runningRuns
  applyDevServers(runningDevServers)
  applyRuns(runningRuns)
  for (const p of projects.value) {
    for (const task of p.tasks.flatMap((t) => (t.engage ? [t, t.engage] : [t]))) {
      // Only a prompt in flight counts: a task that is still cloning or setting up is 'running' too, but has no agent yet.
      if (task.status !== 'running' || task.checkout?.state !== 'ready' || running.includes(task.id)) continue
      if (sending.has(task.id)) continue
      task.sessionStarted = true // it had been running, so Claude has the session
      for (const m of task.messages) if (m.kind === 'tool' && m.status === 'running') m.status = 'error'
      activeRuns.delete(task.id)
      applyAgentEvent(task, { type: 'process_exit', code: null, stderr: 'The connection to the local server dropped while this was running, so the rest of its output was lost. Any work it did is still in the checkout: send another prompt to continue.' })
      const last = task.messages[task.messages.length - 1]
      if (last?.kind === 'error') last.interrupted = true
    }
  }
}
platform.onAgentsSync?.(syncAgents)

// ---- Persistence ----

const saver = createSaveScheduler(saveNow, { delay: () => (platform.shared ? 200 : 400) })
function saveNow() {
  saver.cancel()
  void platform.saveState(stateJson(projects.value, selectedId.value, usage.value)).catch(() => { /* the next change tries again */ })
}

/** Where others' changes go: the same shape as the saved state, over the live values. */
const liveState = {
  get projects() { return projects.value },
  set projects(v: Project[]) { projects.value = v },
  get usage() { return usage.value },
  set usage(v: UsageState) { usage.value = v },
}

function shareState() {
  platform.shared?.connect(
    () => { identifyMessages(projects.value, () => newId('m')); return stateObject(projects.value, selectedId.value, usage.value) },
    (ops) => { applyOps(liveState, ops); restoreTypes(projects.value) },
  )
}

/** Loads saved state, then starts auto-saving. Must finish before the UI mounts. */
export async function init() {
  const text = await platform.loadState().catch(() => null)
  const others = (platform.shared?.peers() ?? 0) > 0
  const saved = deserialize(text, others)
  projects.value = saved.projects
  // (After a page reload the agent process may still be waiting; tell it the answer is no.)
  for (const id of saved.orphanedApprovals) platform.respondApproval(id, { allow: false, message: 'The app was reloaded before this was answered.' }).catch(() => {})
  selectedId.value = saved.selectedId
  usage.value = saved.usage
  shareState()
  // A first reading of each harness's usage, before any prompt has run (the CLIs report it without spending tokens). Taken after the saved usage is loaded so that cannot overwrite it.
  Promise.resolve().then(() => platform.probeUsage?.() ?? []).then((events) => { for (const ev of events) handleAgentEvent('', ev) }).catch(() => { /* no reading: the meter waits for a run */ })
  if (reportedDevServers && !others) applyDevServers(reportedDevServers)
  if (reportedRuns && !others) applyRuns(reportedRuns)
  // Only start watching after loading, so an empty initial state can never overwrite the saved one.
  // Not a deep watch, which would walk every transcript at every keystroke: only what has changed is read again.
  watch(() => stateChanges(projects.value, selectedId.value, usage.value), (now, before) => saver.changed(onlyDraftsChanged(now, before)))
  // Repaired state is sent now, not at the first change, so that the next client to join sees it.
  if (platform.shared && !others && text !== null) saveNow()
  window.addEventListener('beforeunload', () => saver.flush())
  // The leader re-measures checkouts as agents finish; the others do it when they see a task's status change.
  watch(() => projects.value.flatMap((p) => p.tasks.map((t) => `${t.id} ${t.status}`)), (now, before) => {
    if (leading()) return
    const old = new Set(before)
    for (const p of projects.value) for (const t of p.tasks) if (!t.archived && !old.has(`${t.id} ${t.status}`) && now.length) void refreshRepoState(t)
  })
  startStatsPolling()
  startPlanetRefresh()
  startTelemetry({ projectCount: () => projects.value.length, send: (r) => platform.sendTelemetry?.(r) ?? Promise.resolve(false), inUse: windowInUse })
  setInterval(() => { if (!leading()) return; for (const p of projects.value) { void advanceFinishes(p); void recoverFromCiFailures(p) } }, 1000)
  for (const p of projects.value) for (const t of p.tasks) if (!t.archived) void refreshRepoState(t)
}
