import type { Task, TokenUsage } from './types'
import { estimatePoints, formatPoints, MIN_COST_USD, MIN_POINTS, pointsPerDollar, type UsageState } from './usage'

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

/** Shown instead of a percentage until the meter has moved enough to convert dollars to points. */
export const CALIBRATING_LABEL = '…%'

export function formatUsd(usd: number): string {
  if (usd <= 0) return '$0'
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
}

const n = (x: number) => x.toLocaleString('en-US')

/** The task's usage as a share of the 5-hour window, or undefined while the conversion is still being calibrated. */
export function taskPoints(c: TaskCost, usage: UsageState): number | undefined {
  return c.prompts ? estimatePoints(c.usd, usage) : undefined
}

/** What to show beside a task: an estimated share of the 5-hour window, or (while calibrating) a dimmed placeholder. Dollars are only in the tooltip. */
export function taskUsageLabel(c: TaskCost, usage: UsageState): { text: string; calibrating: boolean } {
  const pts = taskPoints(c, usage)
  return pts === undefined ? { text: CALIBRATING_LABEL, calibrating: true } : { text: formatPoints(pts), calibrating: false }
}

/** Hover text with the exact figures, and how the percentage was worked out. */
export function costTooltip(c: TaskCost, usage?: UsageState): string {
  const t = c.tokens
  const total = t.input + t.output + t.cacheRead + t.cacheWrite
  const lines = [`$${c.usd.toFixed(4)} over ${c.prompts} prompt${c.prompts === 1 ? '' : 's'}`]
  if (total) lines.push(`${n(total)} tokens: ${n(t.input)} in, ${n(t.output)} out, ${n(t.cacheRead)} cache read, ${n(t.cacheWrite)} cache write`)
  if (usage) {
    const k = pointsPerDollar(usage)
    if (k !== undefined) {
      lines.push(`Estimated at ${formatPoints(c.usd * k)} of a 5-hour window (about ${k.toFixed(1)} points per dollar, learned from ${usage.calibration.points.toFixed(0)} points of observed usage). Only an estimate: Claude reports whole percent, for your whole account.`)
    } else {
      const morePoints = Math.max(0, MIN_POINTS - usage.calibration.points)
      const moreSpend = Math.max(0, MIN_COST_USD - usage.calibration.costUsd)
      lines.push(`Calibrating: showing …% until the 5-hour meter has been seen to move about ${morePoints.toFixed(0)} more point${morePoints === 1 ? '' : 's'} (and $${moreSpend.toFixed(2)} more has been spent) across runs.`)
    }
  }
  return lines.join('\n')
}
