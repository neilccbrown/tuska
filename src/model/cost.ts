import type { Task, TokenUsage } from './types'

export interface TaskCost {
  usd: number
  tokens: TokenUsage
  /** Number of prompts that have reported a cost. */
  prompts: number
}

/** Cumulative cost of a task: the sum of its per-prompt summaries. */
export function taskCost(task: Task): TaskCost {
  const c: TaskCost = { usd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, prompts: 0 }
  for (const m of task.messages) {
    if (m.kind !== 'summary') continue
    c.prompts++
    c.usd += m.costUsd
    if (m.tokens) {
      c.tokens.input += m.tokens.input
      c.tokens.output += m.tokens.output
      c.tokens.cacheRead += m.tokens.cacheRead
      c.tokens.cacheWrite += m.tokens.cacheWrite
    }
  }
  return c
}

export function formatUsd(usd: number): string {
  if (usd <= 0) return '$0'
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
}

const n = (x: number) => x.toLocaleString('en-US')

/** Hover text with the exact figures. */
export function costTooltip(c: TaskCost): string {
  const t = c.tokens
  const total = t.input + t.output + t.cacheRead + t.cacheWrite
  return `$${c.usd.toFixed(4)} over ${c.prompts} prompt${c.prompts === 1 ? '' : 's'}` +
    (total ? `\n${n(total)} tokens: ${n(t.input)} in, ${n(t.output)} out, ${n(t.cacheRead)} cache read, ${n(t.cacheWrite)} cache write` : '')
}
