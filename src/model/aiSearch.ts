import { taskLabel } from './taskLabel'
import type { HitSource } from './search'
import type { ChatMessage, Project, Task } from './types'

/** Characters of conversation digest sent in one request (the backend refuses more than 200 000). */
export const DIGEST_BUDGET = 150_000
/** Characters kept of one message, by kind: what was asked matters most, then what was said back. */
const CLIP: Partial<Record<ChatMessage['kind'], number>> = { user: 300, assistant: 220, error: 150, note: 150 }
const MAX_RESULTS = 10

export interface AiHit {
  taskId: string
  /** Which conversation of the task the message is in (the task's own unless the answer said otherwise). */
  source: HitSource
  /** For a finished Engage conversation: its position in the task's list. */
  pastIndex?: number
  /** A message in that conversation, when the answer named one. */
  index?: number
  reason: string
}

const clip = (text: string, n: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > n ? flat.slice(0, n) + '…' : flat
}

/** The conversation a hit points into. */
export function conversationOf(task: Task, hit: Pick<AiHit, 'source' | 'pastIndex'>): ChatMessage[] {
  if (hit.source === 'engage') return task.engage?.messages ?? []
  if (hit.source === 'past') return task.engagements?.[hit.pastIndex ?? -1]?.messages ?? []
  return task.messages
}

/** Digest lines of one conversation, keeping its start and end when it is longer than `share` characters. */
function conversationLines(prefix: string, messages: ChatMessage[], share: number): string[] {
  const lines: string[] = []
  messages.forEach((m, index) => {
    const n = CLIP[m.kind]
    const text = n && 'text' in m ? clip(m.text, n) : ''
    if (text) lines.push(`${prefix}.${index} ${m.kind}: ${text}`)
  })
  if (lines.reduce((a, l) => a + l.length + 1, 0) <= share) return lines
  const keep = (list: string[]) => { const out: string[] = []; let used = 0; for (const l of list) { if (used + l.length + 1 > share / 2) break; out.push(l); used += l.length + 1 } return out }
  const start = keep(lines)
  const end = keep([...lines].reverse()).reverse().filter((l) => !start.includes(l))
  return [...start, '…', ...end]
}

/**
 * A compact text view of a project's conversations for the model to pick from. Tasks are numbered by position and
 * messages by their index (`3.12` is message 12 of task 3; `3e.4` is in its Engage conversation, `3p0.4` in its first
 * finished one), so the answer can name them. Tool calls and thinking are left out. A conversation too long for its
 * share of the budget keeps its start and its end.
 */
export function buildDigest(project: Project, budget = DIGEST_BUDGET): string {
  const share = Math.max(600, Math.floor(budget / Math.max(1, project.tasks.length)))
  return project.tasks.map((task, i) => {
    const n = i + 1
    const head = `## ${n}: ${clip(taskLabel(task), 120)}${task.archived ? ' (archived)' : ''}`
    const convs: [string, ChatMessage[]][] = [[`${n}`, task.messages]]
    if (task.engage?.messages.length) convs.push([`${n}e`, task.engage.messages])
    task.engagements?.forEach((e, k) => { if (e.messages.length) convs.push([`${n}p${k}`, e.messages]) })
    const each = Math.floor(share / convs.length)
    return [head, ...convs.flatMap(([prefix, messages]) => conversationLines(prefix, messages, each))].join('\n')
  }).join('\n\n')
}

/**
 * Reads the model's answer: lines like `3.12 | why`, `3e.4 | why` or `3 | why`. Lines naming a task or message that
 * does not exist are dropped, as is a repeat of the same place.
 */
export function parseAnswer(project: Project, answer: string): AiHit[] {
  const hits: AiHit[] = []
  const seen = new Set<string>()
  for (const line of answer.split('\n')) {
    const m = /^\W*(\d+)(?:(e)|p(\d+))?(?:\.(\d+))?\s*[|:–—-]\s*(.+?)\s*$/.exec(line)
    if (!m) continue
    const task = project.tasks[Number(m[1]) - 1]
    if (!task) continue
    const source: HitSource = m[2] ? 'engage' : m[3] !== undefined ? 'past' : 'task'
    const pastIndex = m[3] === undefined ? undefined : Number(m[3])
    const index = m[4] === undefined ? undefined : Number(m[4])
    if (index !== undefined && index >= conversationOf(task, { source, pastIndex }).length) continue
    if (source === 'engage' && !task.engage) continue
    const key = `${task.id}/${source}${pastIndex ?? ''}/${index ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({ taskId: task.id, source, pastIndex, index, reason: m[5] })
    if (hits.length >= MAX_RESULTS) break
  }
  return hits
}
