import type { RepoStats } from '../platform'

/**
 * How often to re-check a project's CI status:
 *  - idle:   nothing queued or running; runs only start when someone pushes, so check rarely
 *  - active: a run is queued or running; check often so its finish shows promptly
 *  - burst:  just after the agent pushed; a run is about to appear, so check often for a short while
 */
export interface PollConfig {
  idleMs: number
  activeMs: number
  burstMs: number
  burstDurationMs: number
  /** Without a GitHub login the API allows only 60 requests an hour (a status check costs 4), so never poll faster than this. */
  anonymousMinMs: number
  /** Likewise for "Done" waiting on CI: the gap between checks of one task when anonymous. */
  anonymousFinishPollMs: number
}

export const DEFAULT_POLL: PollConfig = {
  idleMs: 5 * 60_000,
  activeMs: 30_000,
  burstMs: 15_000,
  burstDurationMs: 2 * 60_000,
  anonymousMinMs: 10 * 60_000,
  anonymousFinishPollMs: 2 * 60_000,
}

export interface PollState {
  now: number
  /** When the post-push burst ends (0 if none). */
  burstUntil: number
  stats?: Pick<RepoStats, 'ciQueued' | 'ciRunning' | 'authenticated'>
}

/** Milliseconds until the next check, given what we last saw. */
export function nextDelay({ now, burstUntil, stats }: PollState, cfg: PollConfig = DEFAULT_POLL): number {
  const live = (stats?.ciQueued ?? 0) > 0 || (stats?.ciRunning ?? 0) > 0
  let delay = cfg.idleMs
  if (live) delay = Math.min(delay, cfg.activeMs)
  if (now < burstUntil) delay = Math.min(delay, cfg.burstMs)
  if (stats?.authenticated === false) delay = Math.max(delay, cfg.anonymousMinMs)
  return delay
}
