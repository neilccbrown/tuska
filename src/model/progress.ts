import { summarizeInput } from './events'
import type { Task } from './types'

const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t }

/**
 * A plain-text digest of what the agent has been doing, for the "Check progress" button: the request, the most recent
 * steps, and (last, so it is what the answer focuses on) whatever is running right now. Kept short on purpose:
 * it goes to a small model and only has to explain what the person can already see scrolling past.
 */
export function progressContext(task: Task, now = Date.now(), maxSteps = 25): string {
  const lines: string[] = []
  const lastUser = [...task.messages].reverse().find((m) => m.kind === 'user')
  if (lastUser?.kind === 'user') lines.push(`REQUEST: ${clip(lastUser.text, 1500)}`)
  const steps: string[] = []
  for (const m of task.messages) {
    if (m.kind === 'assistant') steps.push(`SAID: ${clip(m.text, 300)}`)
    else if (m.kind === 'tool' && !m.parentId) steps.push(`${m.status === 'running' ? 'RUNNING' : m.status === 'error' ? 'FAILED' : 'DONE'}: ${m.name} ${clip(summarizeInput(m.input), 200)}${m.status !== 'running' && m.output ? ` -> ${clip(m.output, 120)}` : ''}`)
    else if (m.kind === 'approval' && m.state === 'pending') steps.push(`WAITING FOR THE USER TO APPROVE: ${m.toolName} ${clip(summarizeInput(m.input), 200)}`)
  }
  const dropped = steps.length - maxSteps
  if (dropped > 0) lines.push(`(${dropped} earlier steps omitted)`)
  lines.push(...steps.slice(-maxSteps))
  if (!steps.length) lines.push('(the agent has not done anything visible yet)')
  const running = task.messages.filter((m) => m.kind === 'tool' && m.status === 'running').length
  lines.push(running ? `${running} tool call(s) are running now.` : 'No tool call is running at this moment (the agent may be thinking or writing).')
  if (task.runStartedAt) lines.push(`The run started ${Math.max(0, Math.round((now - task.runStartedAt) / 1000))} seconds ago.`)
  return lines.join('\n')
}
