import { summarizeInput } from '../../electron/agentEvents'
import { QUESTION_TOOL } from './questions'
import type { Task } from './types'

/** How much of a tool call's command (or other input) an archived task keeps. */
export const ARCHIVED_INPUT_CHARS = 200

function shorten(input: Record<string, unknown>): Record<string, unknown> {
  if (JSON.stringify(input).length <= ARCHIVED_INPUT_CHARS) return input
  const main = ['command', 'file_path', 'pattern', 'path', 'url', 'query', 'detail'].find((k) => typeof input[k] === 'string')
  const text = main ? summarizeInput({ [main]: input[main] }) : JSON.stringify(input)
  const cut = text.length > ARCHIVED_INPUT_CHARS ? `${text.slice(0, ARCHIVED_INPUT_CHARS)}…` : text
  return { [main ?? 'detail']: cut }
}

/**
 * Drops what an archived task's tool calls produced and cuts their input short, for good: it is most of the size of the saved
 * state. What was said, and the questions asked and answered, are kept. Safe to repeat.
 */
export function trimArchived(task: Task): void {
  for (const m of task.messages) {
    if (m.kind === 'tool' && !m.trimmed && m.name !== QUESTION_TOOL) {
      m.input = shorten(m.input)
      delete m.output
      delete m.patch
      m.trimmed = true
    } else if (m.kind === 'approval' && !m.trimmed && m.toolName !== QUESTION_TOOL) {
      m.input = shorten(m.input)
      m.trimmed = true
    }
  }
  if (task.engage) trimArchived(task.engage)
  task.engagements?.forEach(trimArchived)
}
