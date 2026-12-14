import type { ChatMessage, Project, Task } from './types'
import { trimArchived } from './archiveTrim'
import { clearBackground } from './events'
import { emptyUsage, type UsageState, isExtraUsage } from './usage'

export const STATE_VERSION = 1

export interface PersistedState {
  version: number
  projects: Project[]
  selectedId?: string
  /** The latest 5-hour/7-day readings and the dollars-to-points calibration. */
  usage?: UsageState
}

export function serialize(projects: Project[], selectedId: string | undefined, usage?: UsageState): string {
  const state: PersistedState = { version: STATE_VERSION, projects, selectedId, usage }
  return JSON.stringify(state)
}

/**
 * Parses saved state and repairs tasks that were mid-flight when the app last closed. `live` means other clients are using it
 * now, so nothing was closed: tasks are left as they are.
 */
export function deserialize(text: string | null, live = false): { projects: Project[]; selectedId?: string; orphanedApprovals: string[]; usage: UsageState } {
  const none = { projects: [], orphanedApprovals: [], usage: emptyUsage() }
  if (!text) return none
  let data: Partial<PersistedState>
  try { data = JSON.parse(text) } catch { return none }
  if (data.version !== STATE_VERSION || !Array.isArray(data.projects)) return none

  const orphanedApprovals: string[] = []
  if (live) {
    const upgrade = (t: Task): Task => ({ ...t, messages: (t.messages ?? []).map(migrateMessage), draft: t.draft ?? '', ...(t.engage ? { engage: upgrade(t.engage) } : {}), ...(t.engagements ? { engagements: t.engagements.map(upgrade) } : {}) })
    const shared = data.projects.map((p) => ({ ...p, tasks: (p.tasks ?? []).map(upgrade) }))
    restoreTypes(shared)
    return { projects: trimAll(shared), selectedId: data.selectedId, orphanedApprovals, usage: repairUsage(data.usage) }
  }
  // A pooled checkout still being made when the app closed is gone with it; finished ones stay for the next new task.
  const projects = data.projects.map((p): Project => ({ ...p, pool: p.pool?.filter((e) => e.state === 'ready' && e.path), tasks: (p.tasks ?? []).map((t) => repairTask(t, orphanedApprovals)) }))
  restoreTypes(projects)
  return { projects: trimAll(projects), selectedId: data.selectedId, orphanedApprovals, usage: repairUsage(data.usage) }
}

/**
 * A task that has been sent a prompt is never without a type. Sharing can leave it so: one client empties the prompt box,
 * which puts an unsent task back to choosing its type, just as another client sends.
 */
export function restoreTypes(projects: Project[]) {
  for (const p of projects) for (const t of p.tasks) if (!t.type && (t.messages?.length || t.queued?.length)) t.type = 'prompt'
}

/** Tasks archived by earlier versions still have their tool output. */
function trimAll(projects: Project[]): Project[] {
  for (const p of projects) for (const t of p.tasks) if (t.archived) trimArchived(t)
  return projects
}

/** Upgrades transcript items saved by earlier versions (tool items used to be { name, detail }). */
function migrateMessage(m: any): ChatMessage {
  if (m.kind === 'tool' && !('input' in m)) {
    return { kind: 'tool', id: '', name: m.name, input: { detail: m.detail ?? '' }, status: 'ok' }
  }
  return m
}

function repairTask(t: Task, orphanedApprovals: string[]): Task {
  const task: Task = { ...t, messages: (t.messages ?? []).map(migrateMessage), draft: t.draft ?? '' }
  // Messages still waiting for the agent when the app closed go back into the prompt box rather than being lost.
  if (task.queued?.length) task.draft = [...task.queued.map((q) => q.text), task.draft].filter(Boolean).join('\n\n')
  delete task.queued
  if (task.engage) task.engage = repairTask(task.engage, orphanedApprovals)
  if (task.engagements) task.engagements = task.engagements.map((e) => repairTask(e, orphanedApprovals))
  delete task.run // nor do run commands
  delete task.awaitingRunCommand
  if (task.reviewDraft?.state === 'filing') task.reviewDraft.state = undefined // the request died with the app
  delete task.devServer // servers do not outlive the app; the host reports any that are still running
  // A question nobody can answer any more (its page or process is gone).
  for (const m of task.messages) {
    if (m.kind === 'approval' && m.state === 'pending') { m.state = 'cancelled'; orphanedApprovals.push(m.id) }
  }
  // A progress check that was still waiting for its answer when the app closed will never get one.
  for (const m of task.messages) if (m.kind === 'note' && m.pending) { m.pending = false; m.text = 'No answer: the app was closed first.' }
  // Early versions saved Claude's cumulative session cost as each prompt's cost. Convert to per-prompt.
  let prevTotal = 0
  for (const m of task.messages) {
    if (m.kind !== 'summary') continue
    if (m.totalCostUsd === undefined) {
      const total = m.costUsd
      m.totalCostUsd = total
      m.costUsd = Math.max(0, total - prevTotal)
    }
    prevTotal = m.totalCostUsd
  }
  if (task.checkout?.state === 'ready' && task.checkout.installing) {
    task.checkout = { state: 'ready', path: task.checkout.path }
    task.setup = { error: 'Setting up was interrupted when the app closed, so dependencies may be incomplete.' }
  } else if (task.checkout?.state === 'setup') {
    // Cloned, but the app closed while installing: usable, but its dependencies may be incomplete.
    task.checkout = { state: 'ready', path: task.checkout.path }
    task.setup = { error: 'Setting up was interrupted when the app closed, so dependencies may be incomplete.' }
    task.status = 'idle'
  } else if (task.checkout?.state === 'cloning') {
    // The clone process died with the app; the partial checkout is not usable.
    task.checkout = { state: 'error', error: 'The clone was interrupted when the app closed.' }
    task.status = 'error'
  } else if (task.status === 'background') {
    task.status = 'awaiting-input' // the process went with the app; nothing will wake the agent now
    clearBackground(task)
  } else if (task.status === 'running') {
    for (const m of task.messages) if (m.kind === 'tool' && m.status === 'running') m.status = 'error'
    task.messages.push({ kind: 'error', text: 'Interrupted: the app was closed while the agent was working. You can send another prompt to continue.', interrupted: true })
    task.status = 'error'
  }
  return task
}

/** Keeps what is usable from saved usage data and drops anything malformed. */
function repairUsage(u: UsageState | undefined): UsageState {
  const out = emptyUsage()
  if (!u || typeof u !== 'object') return out
  const ok = (w: unknown): w is NonNullable<UsageState['fiveHour']> =>
    !!w && typeof w === 'object' && ['utilization', 'resetsAt', 'at'].every((k) => Number.isFinite((w as Record<string, unknown>)[k]))
  if (ok(u.fiveHour)) out.fiveHour = u.fiveHour
  if (ok(u.sevenDay)) out.sevenDay = u.sevenDay
  if (ok(u.lastRunEnd)) out.lastRunEnd = u.lastRunEnd
  if (Array.isArray(u.modelWeeks)) { const m = u.modelWeeks.filter((w) => ok(w) && typeof w.model === 'string'); if (m.length) out.modelWeeks = m }
  if (isExtraUsage(u.extraUsage)) out.extraUsage = u.extraUsage
  if (Array.isArray(u.history)) { const h = u.history.filter(ok); if (h.length) out.history = h }
  if (Array.isArray(u.weekHistory)) { const h = u.weekHistory.filter(ok); if (h.length) out.weekHistory = h }
  const c = u.calibration
  if (c && Number.isFinite(c.costUsd) && Number.isFinite(c.points) && c.costUsd >= 0 && c.points >= 0) out.calibration = { costUsd: c.costUsd, points: c.points }
  if (Number.isFinite(u.spendUsd) && (u.spendUsd as number) >= 0) out.spendUsd = u.spendUsd
  for (const k of ['claude', 'codex', 'copilot'] as const) {
    const a = u.allowances?.[k]
    if (a && Number.isFinite(a.at) && Array.isArray(a.windows)) (out.allowances ??= {})[k] = { ...a, windows: a.windows.filter((w) => w && Number.isFinite(w.utilization)) }
  }
  return out
}
