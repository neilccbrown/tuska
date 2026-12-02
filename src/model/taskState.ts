import type { Task } from './types'

export const hasPendingApproval = (task: Task) => task.messages.some((m) => m.kind === 'approval' && m.state === 'pending')

/** True while the agent's process is alive: working, or paused waiting for the user to approve something. */
export const isBusy = (task: Task) => task.status === 'running' || hasPendingApproval(task)
