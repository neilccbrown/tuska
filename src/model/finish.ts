import type { CommitCi } from '../platform/types'
import type { DoneWhen } from './types'
import { readJsonPref } from './uiPrefs'

export const DONE_CHOICES: { id: DoneWhen; label: string; help: string }[] = [
  { id: 'ci', label: 'CI has passed', help: 'The pushed commit’s CI runs have passed (or it has none).' },
  { id: 'merged', label: 'The change has been merged into the target branch', help: 'The work has been merged into the target branch (origin’s default branch unless another is set), as of its last fetch.' },
  { id: 'pr', label: 'A pull request has been created', help: 'A pull (or merge) request exists for the pushed commit.' },
]

/** How a project decides a task is Done: its own choice, else CI passing (the original behaviour). */
export const doneWhenFor = (project?: { doneWhen?: DoneWhen }): DoneWhen => project?.doneWhen ?? 'ci'


/** How "Done" waits for CI. Overridable (localStorage `tuska.ci-timing`, JSON) so tests need not wait for real time. */
export interface FinishTiming {
  /** Gap between CI checks for the same task. */
  pollMs: number
  /** After a push, how long to keep seeing "no CI runs" before concluding the commit has no CI. Runs take a moment to appear. */
  noCiGraceMs: number
}

export const DEFAULT_FINISH_TIMING: FinishTiming = { pollMs: 15000, noCiGraceMs: 30000 }

export function loadFinishTiming(): FinishTiming {
  const o = readJsonPref('tuska.ci-timing') as Partial<Record<keyof FinishTiming, unknown>> | null | undefined
  return {
    pollMs: typeof o?.pollMs === 'number' ? o.pollMs : DEFAULT_FINISH_TIMING.pollMs,
    noCiGraceMs: typeof o?.noCiGraceMs === 'number' ? o.noCiGraceMs : DEFAULT_FINISH_TIMING.noCiGraceMs,
  }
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
