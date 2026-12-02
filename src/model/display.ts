import type { ChatMessage, MessageKind } from './types'

/**
 * How a transcript item appears:
 *  - shown:     visible, and (for items with a header) expanded
 *  - collapsed: folded away (tool calls become small ▶ chips that share a line), click to expand
 *  - hidden:    not displayed unless "show hidden" is switched on
 *
 * This file is the one place to tune the transcript's look. Change a value and the GUI follows.
 */
export type DisplayMode = 'shown' | 'collapsed' | 'hidden'

/** Default per kind of item. */
export const kindDisplay: Record<MessageKind, DisplayMode> = {
  user: 'shown',
  assistant: 'shown',
  error: 'shown',
  verification: 'shown',
  approval: 'shown',
  thinking: 'collapsed',
  tool: 'collapsed', // refined per tool below
  summary: 'collapsed',
  session: 'hidden',
}

/** Per-tool override for `tool` items, keyed by tool name. Unlisted tools use kindDisplay.tool. */
export const toolDisplay: Record<string, DisplayMode> = {
  Edit: 'collapsed',
  MultiEdit: 'collapsed',
  Write: 'collapsed',
  Bash: 'collapsed',
  TodoWrite: 'collapsed',
  Read: 'collapsed',
  Grep: 'collapsed',
  Glob: 'collapsed',
  ToolSearch: 'hidden',
}

export function displayFor(m: ChatMessage): DisplayMode {
  if (m.kind === 'tool') return toolDisplay[m.name] ?? kindDisplay.tool
  if (m.kind === 'approval' && m.state !== 'pending') return 'collapsed' // once answered, just a line in the history
  return kindDisplay[m.kind]
}
