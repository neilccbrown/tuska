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

export type ModelWindow = UsageWindow & { model: string }

/** This month's usage credits, in whole units of `currency`. No `limit` when none is set. */
export interface ExtraUsage { used: number; limit?: number; currency: string }

export interface UsageState {
  fiveHour?: UsageWindow
  sevenDay?: UsageWindow
  /** Weekly limits for one model only (e.g. Fable), for accounts that have them. */
  modelWeeks?: ModelWindow[]
  /** Claude's usage credits, when they are turned on. */
  extraUsage?: ExtraUsage
  /** The 5-hour reading at the end of the previous run: the baseline for measuring the next run. */
  lastRunEnd?: UsageWindow
  /** Recent 5-hour readings (oldest first, at most an hour and a bit old), used to measure the recent pace. */
  history?: UsageWindow[]
  /** Recent 7-day readings (oldest first, about a day and a bit), thinned to one per few minutes. */
  weekHistory?: UsageWindow[]
  /** Totals behind the dollars-to-points conversion. */
  calibration: { costUsd: number; points: number }
  /** Dollars spent by Claude runs started here: the only figure there is on a credit plan, which has no windows. */
  spendUsd?: number
  /** What the other harnesses (and Claude's credits) last reported. */
  allowances?: Partial<Record<HarnessKey, Allowance>>
}

export type HarnessKey = 'claude' | 'codex' | 'copilot'

/** One reading of a harness's allowance windows and credits, and when it was read. */
export interface Allowance {
  at: number
  windows: { minutes?: number; utilization: number; resetsAt?: number; label?: string }[]
  credits?: { balance?: number; unlimited?: boolean }
  overage?: boolean
  plan?: string
}

/** Records an `allowance` event. A reading with no windows (Claude's overage flag) updates only what it carries. */
export function recordAllowance(
  state: UsageState,
  ev: { harness: HarnessKey; windows?: Allowance['windows']; credits?: Allowance['credits']; overage?: boolean; plan?: string },
  now: number,
) {
  const all = (state.allowances ??= {})
  const a = (all[ev.harness] ??= { at: now, windows: [] })
  a.at = now
  const windows = (ev.windows ?? []).filter((w) => num(w?.utilization) && (w.resetsAt === undefined || num(w.resetsAt)))
  if (windows.length) a.windows = windows.map((w) => ({ minutes: num(w.minutes) ? w.minutes : undefined, utilization: w.utilization, resetsAt: w.resetsAt, label: w.label }))
  if (ev.credits) a.credits = ev.credits
  if (ev.overage !== undefined) a.overage = ev.overage
  if (ev.plan) a.plan = ev.plan
}

/** "5h", "7d", "30d", "90m". */
export function windowLabel(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440}d`
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`
  return `${Math.round(minutes)}m`
}

/** "$12.40", "$0.07", "$130". */
export const formatUsd = (usd: number) => `$${usd < 100 ? usd.toFixed(2) : Math.round(usd)}`

/** An amount of usage credits in its own currency: "$10.11", "€40.00". */
export const formatMoney = (amount: number, currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount)

export const emptyUsage = (): UsageState => ({ calibration: { costUsd: 0, points: 0 } })

/** Calibration needs this much observed movement before its estimates are shown. */
export const MIN_POINTS = 5
export const MIN_COST_USD = 0.25
/** Only compare two runs this close together; across a long gap other usage is likely to have moved the meter too. */
export const MAX_PAIR_GAP_MS = 15 * 60_000

type Reading = { fiveHour?: UsageWindow; sevenDay?: UsageWindow; modelWeeks?: ModelWindow[]; extraUsage?: ExtraUsage | null }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export const isExtraUsage = (x: any): x is ExtraUsage =>
  num(x?.used) && (x.limit === undefined || num(x.limit)) && /^[A-Z]{3}$/.test(x.currency)

/** Extracts readings from a `quota` event; undefined if it carries none. */
export function readingFromEvent(ev: { fiveHour?: { utilization: number; resetsAt: number }; sevenDay?: { utilization: number; resetsAt: number }; modelWeeks?: { model: string; utilization: number; resetsAt: number }[]; extraUsage?: ExtraUsage | null } | null | undefined, now: number): Reading | undefined {
  const read = (x: { utilization: number; resetsAt: number } | undefined): UsageWindow | undefined =>
    num(x?.utilization) && num(x?.resetsAt) ? { utilization: x.utilization, resetsAt: x.resetsAt, at: now } : undefined
  const fiveHour = read(ev?.fiveHour)
  const sevenDay = read(ev?.sevenDay)
  const modelWeeks = Array.isArray(ev?.modelWeeks)
    ? ev.modelWeeks.flatMap((m) => { const w = read(m); return w && typeof m.model === 'string' ? [{ model: m.model, ...w }] : [] })
    : undefined
  const extra = ev?.extraUsage === null || isExtraUsage(ev?.extraUsage) ? ev.extraUsage : undefined
  return fiveHour || sevenDay || modelWeeks || extra !== undefined ? { fiveHour, sevenDay, modelWeeks, extraUsage: extra } : undefined
}

/** How far back the recent pace looks. */
export const RATE_WINDOW_MS = 3_600_000
/** How far back the weekly pace looks. */
export const WEEK_RATE_WINDOW_MS = 24 * 3_600_000
const WEEK_HISTORY_MS = WEEK_RATE_WINDOW_MS + 2 * 3_600_000
const WEEK_THIN_MS = 5 * 60_000
export const SEVEN_DAYS_S = 7 * 86400
const HISTORY_MS = RATE_WINDOW_MS + 15 * 60_000

export function recordReading(state: UsageState, r: Reading) {
  if (r.modelWeeks) state.modelWeeks = r.modelWeeks.length ? r.modelWeeks : undefined
  if (r.extraUsage !== undefined) state.extraUsage = r.extraUsage ?? undefined
  if (r.fiveHour) {
    state.fiveHour = r.fiveHour
    const at = r.fiveHour.at
    state.history = [...(state.history ?? []), r.fiveHour].filter((h) => at - h.at <= HISTORY_MS)
  }
  if (r.sevenDay) {
    state.sevenDay = r.sevenDay
    const at = r.sevenDay.at
    const kept = (state.weekHistory ?? []).filter((h) => at - h.at <= WEEK_HISTORY_MS)
    // Several events arrive per prompt: keep one reading per few minutes so a day of use stays small.
    if (kept.length && at - kept[kept.length - 1].at < WEEK_THIN_MS) kept.pop()
    state.weekHistory = [...kept, r.sevenDay]
  }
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
 * How fast the 5-hour window is being used, in percentage points per hour: over the last hour at most (using the
 * oldest reading of this window within that hour), or since the window began if there is nothing suitable. An even
 * pace is 20. Undefined very early in a window, where it would be mostly noise.
 */
export function burnRate(w: UsageWindow | undefined, history: UsageWindow[] = []): number | undefined {
  return paceRate(w, history, FIVE_HOURS_S, RATE_WINDOW_MS, 10 * 60_000, 3_600_000, 0.25)
}

/** The same for the 7-day window, in percentage points per day over the last day at most. An even pace is about 14.3. */
export function dayRate(w: UsageWindow | undefined, history: UsageWindow[] = []): number | undefined {
  return paceRate(w, history, SEVEN_DAYS_S, WEEK_RATE_WINDOW_MS, 30 * 60_000, 86_400_000, 0.25)
}

function paceRate(w: UsageWindow | undefined, history: UsageWindow[], windowS: number, lookbackMs: number, minGapMs: number, unitMs: number, minElapsedUnits: number): number | undefined {
  if (!w) return undefined
  const base = history.find((h) => h.resetsAt === w.resetsAt && w.at - h.at <= lookbackMs && w.at - h.at >= minGapMs && h.utilization <= w.utilization)
  if (base) {
    const rate = ((w.utilization - base.utilization) * 100) / ((w.at - base.at) / unitMs)
    return rate > 0 ? rate : undefined
  }
  const elapsedUnits = (w.at - (w.resetsAt - windowS) * 1000) / unitMs
  return elapsedUnits >= minElapsedUnits && w.utilization > 0 ? (w.utilization * 100) / elapsedUnits : undefined
}

/** How far through its 5 hours the window is at `nowMs`, 0..1. */
export const windowProgress = (w: UsageWindow, nowMs: number, windowS = FIVE_HOURS_S) =>
  Math.min(1, Math.max(0, (nowMs / 1000 - (w.resetsAt - windowS)) / windowS))

/** "2h 47m", "12m", "<1m". */
export function formatDuration(ms: number): string {
  const mins = Math.floor(ms / 60_000)
  if (mins < 1) return '<1m'
  const h = Math.floor(mins / 60)
  return h ? `${h}h ${String(mins % 60).padStart(2, '0')}m` : `${mins}m`
}

/** How the 5-hour pace figure is flagged: over an even pace (20%/h) is "fast" (yellow), over 25%/h "very-fast" (red). */
export function paceLevel(rate: number | undefined): 'fast' | 'very-fast' | undefined {
  const r = rate ?? 0
  return r > 25 ? 'very-fast' : r > 20 ? 'fast' : undefined
}
