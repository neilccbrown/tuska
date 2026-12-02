import type { ChatMessage } from './types'

export interface TranscriptEntry {
  item: ChatMessage
  /** Index in the task's message list (stable key; messages are append-only). */
  index: number
}

export type TranscriptGroup =
  | { kind: 'single'; key: string; entry: TranscriptEntry }
  /** Consecutive tool calls, laid out in a wrapping row so folded ones can share a line. */
  | { kind: 'tools'; key: string; entries: TranscriptEntry[] }

/** Groups runs of consecutive tool calls; every other item stands alone. */
export function groupTranscript(messages: ChatMessage[]): TranscriptGroup[] {
  const groups: TranscriptGroup[] = []
  messages.forEach((item, index) => {
    const entry = { item, index }
    const last = groups[groups.length - 1]
    if (item.kind !== 'tool') groups.push({ kind: 'single', key: `m${index}`, entry })
    else if (last?.kind === 'tools') last.entries.push(entry)
    else groups.push({ kind: 'tools', key: `t${index}`, entries: [entry] })
  })
  return groups
}
