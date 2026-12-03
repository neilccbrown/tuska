import type { CommitCi } from '../platform/types'

/** How "Done" waits for CI. Overridable (localStorage `tuska.ci-timing`, JSON) so tests need not wait for real time. */
export interface FinishTiming {
  /** Gap between CI checks for the same task. */
  pollMs: number
  /** After a push, how long to keep seeing "no CI runs" before concluding the commit has no CI. Runs take a moment to appear. */
  noCiGraceMs: number
}

export const DEFAULT_FINISH_TIMING: FinishTiming = { pollMs: 15000, noCiGraceMs: 30000 }

export function loadFinishTiming(): FinishTiming {
  try {
    const o = JSON.parse(localStorage.getItem('tuska.ci-timing') ?? '{}')
    return {
      pollMs: typeof o?.pollMs === 'number' ? o.pollMs : DEFAULT_FINISH_TIMING.pollMs,
      noCiGraceMs: typeof o?.noCiGraceMs === 'number' ? o.noCiGraceMs : DEFAULT_FINISH_TIMING.noCiGraceMs,
    }
  } catch { return { ...DEFAULT_FINISH_TIMING } }
}

/** What to do about a task waiting to be archived, given CI's state for its pushed commit. */
export function decideFinish(ci: Pick<CommitCi, 'state'>, msSincePush: number, timing: FinishTiming): 'archive' | 'fail' | 'wait' {
  switch (ci.state) {
    case 'passed': return 'archive'
    case 'failed': return 'fail'
    case 'none': return msSincePush >= timing.noCiGraceMs ? 'archive' : 'wait'
    default: return 'wait'
  }
}
