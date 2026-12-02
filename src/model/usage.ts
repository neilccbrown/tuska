/**
 * Usage as a share of Claude's rolling 5-hour allowance.
 *
 * The meter is exact: the CLI reports `rate_limit_event`s carrying the account's utilization of the 5-hour and
 * 7-day windows (whole percent, account-wide, so it also counts any other Claude use) and when each resets.
 *
 * Per-task figures are ESTIMATES. A prompt's token cost in dollars is known exactly, but a window's size in dollars is
 * not published, so we learn "points of the window per dollar" from the meter itself: after each run, note how far the
 * meter moved against what the run cost (see finishRun). With 1-point resolution that is noisy for a single prompt,
 * so it only becomes usable once enough movement has been observed.
 */
export const FIVE_HOURS_S = 5 * 3600

export interface UsageWindow {
  /** 0..1 (the CLI reports whole percent, e.g. 0.62). */
  utilization: number
  /** Epoch seconds at which this window resets. */
  resetsAt: number
  /** Epoch milliseconds when we read it. */
  at: number
}

export interface UsageState {
  fiveHour?: UsageWindow
  sevenDay?: UsageWindow
  /** The 5-hour reading at the end of the previous run: the baseline for measuring the next run. */
  lastRunEnd?: UsageWindow
  /** Totals behind the dollars-to-points conversion. */
  calibration: { costUsd: number; points: number }
}

export const emptyUsage = (): UsageState => ({ calibration: { costUsd: 0, points: 0 } })

/** Calibration needs this much observed movement before its estimates are shown. */
export const MIN_POINTS = 5
export const MIN_COST_USD = 0.25
/** Only compare two runs this close together; across a long gap other usage is likely to have moved the meter too. */
export const MAX_PAIR_GAP_MS = 15 * 60_000

type Reading = { fiveHour?: UsageWindow; sevenDay?: UsageWindow }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Extracts readings from a raw `rate_limit_event`; undefined if it carries none. */
export function readingFromEvent(ev: any, now: number): Reading | undefined {
  const w = ev?.rate_limit_info?.unifiedWindows
  const read = (x: any): UsageWindow | undefined =>
    num(x?.utilization) && num(x?.resetsAt) ? { utilization: x.utilization, resetsAt: x.resetsAt, at: now } : undefined
  const fiveHour = read(w?.five_hour)
  const sevenDay = read(w?.seven_day)
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : undefined
}

export function recordReading(state: UsageState, r: Reading) {
  if (r.fiveHour) state.fiveHour = r.fiveHour
  if (r.sevenDay) state.sevenDay = r.sevenDay
}

export interface RunSummary {
  costUsd: number
  /** The last 5-hour reading seen during the run (reflects the run's final request). */
  lastReading?: UsageWindow
  /** Another run was active at the same time, so the meter moved for more than one reason. */
  overlapped: boolean
}

/** Learns from a finished run: how far did the meter move, compared with what the run cost? */
export function finishRun(state: UsageState, run: RunSummary) {
  const end = run.lastReading
  if (!end) return
  const prev = state.lastRunEnd
  const comparable =
    prev && !run.overlapped && run.costUsd > 0 &&
    prev.resetsAt === end.resetsAt && // same window (a reset would make the meter fall)
    end.at - prev.at <= MAX_PAIR_GAP_MS &&
    end.utilization >= prev.utilization
  if (comparable) {
    state.calibration.costUsd += run.costUsd
    // Rounded to hundredths of a point: 0.12 - 0.10 is 0.01999... in floating point, which would drift sums below thresholds.
    state.calibration.points += Math.round((end.utilization - prev.utilization) * 10_000) / 100
  }
  state.lastRunEnd = end
}

/** Percentage points of a 5-hour window per dollar, once there is enough data to say. */
export function pointsPerDollar(state: UsageState): number | undefined {
  const c = state.calibration
  return c.points >= MIN_POINTS && c.costUsd >= MIN_COST_USD ? c.points / c.costUsd : undefined
}

export const estimatePoints = (costUsd: number, state: UsageState): number | undefined => {
  const k = pointsPerDollar(state)
  return k === undefined ? undefined : costUsd * k
}

/** "~3%", "~0.4%", "<0.1%". */
export function formatPoints(points: number): string {
  if (points <= 0) return '0%'
  if (points < 0.1) return '<0.1%'
  return points < 10 ? `~${points.toFixed(1)}%` : `~${Math.round(points)}%`
}

export const windowExpired = (w: UsageWindow | undefined, nowMs: number) => !!w && nowMs / 1000 >= w.resetsAt

/**
 * How fast the 5-hour window is being used, in percentage points per hour since the window began. An even pace is 20.
 * Undefined very early in a window, where it would be mostly noise.
 */
export function burnRate(w: UsageWindow | undefined): number | undefined {
  if (!w) return undefined
  const elapsedHours = (w.at / 1000 - (w.resetsAt - FIVE_HOURS_S)) / 3600
  return elapsedHours >= 0.25 && w.utilization > 0 ? (w.utilization * 100) / elapsedHours : undefined
}

/** "2h 47m", "12m", "<1m". */
export function formatDuration(ms: number): string {
  const mins = Math.floor(ms / 60_000)
  if (mins < 1) return '<1m'
  const h = Math.floor(mins / 60)
  return h ? `${h}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`
}
