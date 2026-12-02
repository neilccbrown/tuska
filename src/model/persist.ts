import type { ChatMessage, Project, Task } from './types'

export const STATE_VERSION = 1

export interface PersistedState {
  version: number
  projects: Project[]
  selectedId?: string
}

export function serialize(projects: Project[], selectedId: string | undefined): string {
  const state: PersistedState = { version: STATE_VERSION, projects, selectedId }
  return JSON.stringify(state)
}

/** Parses saved state and repairs tasks that were mid-flight when the app last closed. */
export function deserialize(text: string | null): { projects: Project[]; selectedId?: string; orphanedApprovals: string[] } {
  const none = { projects: [], orphanedApprovals: [] }
  if (!text) return none
  let data: Partial<PersistedState>
  try { data = JSON.parse(text) } catch { return none }
  if (data.version !== STATE_VERSION || !Array.isArray(data.projects)) return none

  const orphanedApprovals: string[] = []
  const projects = data.projects.map((p): Project => ({ ...p, tasks: (p.tasks ?? []).map((t) => repairTask(t, orphanedApprovals)) }))
  return { projects, selectedId: data.selectedId, orphanedApprovals }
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
  // A question nobody can answer any more (its page or process is gone).
  for (const m of task.messages) {
    if (m.kind === 'approval' && m.state === 'pending') { m.state = 'cancelled'; orphanedApprovals.push(m.id) }
  }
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
  if (task.checkout?.state === 'cloning') {
    // The clone process died with the app; the partial checkout is not usable.
    task.checkout = { state: 'error', error: 'The clone was interrupted when the app closed.' }
    task.status = 'error'
  } else if (task.status === 'running') {
    for (const m of task.messages) if (m.kind === 'tool' && m.status === 'running') m.status = 'error'
    task.messages.push({ kind: 'error', text: 'Interrupted: the app was closed while the agent was working. You can send another prompt to continue.' })
    task.status = 'error'
  }
  return task
}
