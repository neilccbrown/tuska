import type { Task } from './types'

export const hasPendingApproval = (task: Task) => task.messages.some((m) => m.kind === 'approval' && m.state === 'pending')

/** True while the agent's process is alive: working, waiting on background work, or paused waiting for the user to approve something. */
export const isBusy = (task: Task) => task.status === 'running' || task.status === 'background' || hasPendingApproval(task)

/** True if messages are queued but a failed run is holding them back: they wait for the user to send them on or cancel them. */
export const queueHeld = (task: Task) => !!task.queued?.length && task.status === 'error' && !isBusy(task)

/** True if the task's run was cut off (app closed, connection lost), so its last prompt may be sent again. */
export function canResend(task: Task): boolean {
  const last = task.messages[task.messages.length - 1]
  return last?.kind === 'error' && !!last.interrupted && !isBusy(task) && task.checkout?.state === 'ready' && task.messages.some((m) => m.kind === 'user')
}
