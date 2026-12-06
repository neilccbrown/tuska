import type { RepoWorkflow } from '../platform'
import type { DoneWhen } from './types'

/** What the new-project wizard pre-selects on its setup step, with the reasons, shown so the user can judge them. */
export interface SetupSuggestion {
  contribute: 'push' | 'pr'
  doneWhen: DoneWhen
  /** A branch to measure against when it is not the remote's default (e.g. `origin/develop`); blank otherwise. */
  target: string
  /** What the suggestion rests on, as sentence fragments. Empty when there was nothing to go on. */
  reasons: string[]
}

/** Too few commits to say how the project works. */
const MIN_SAMPLE = 5

/**
 * Chooses how contributions are made, when a task counts as Done and which branch to measure against, from how the
 * repository's recent history looks. A fork (an upstream is set) contributes by pull request whatever its history says.
 */
export function suggestSetup(w: RepoWorkflow | undefined, hasUpstream: boolean): SetupSuggestion {
  const reasons: string[] = []
  const branch = w?.defaultBranch ?? 'the default branch'
  const known = !!w && w.sampled >= MIN_SAMPLE

  let contribute: SetupSuggestion['contribute'] = 'push'
  if (hasUpstream) {
    contribute = 'pr'
    reasons.push('an upstream repository is set, so changes go there by pull request')
  } else if (known && w.viaPr * 2 >= w.sampled) {
    contribute = 'pr'
    reasons.push(`${w.viaPr} of the last ${w.sampled} commits on ${branch} came from pull requests`)
  } else if (known) {
    reasons.push(w.viaPr === 0
      ? `none of the last ${w.sampled} commits on ${branch} came from a pull request`
      : `only ${w.viaPr} of the last ${w.sampled} commits on ${branch} came from pull requests`)
  }

  let doneWhen: DoneWhen = 'ci'
  if (w?.ci) reasons.push(`${w.ci} is set up`)
  else if (w && contribute === 'pr') {
    // Nothing to wait for but the pull request itself.
    doneWhen = 'pr'
    reasons.push('no CI was found')
  } else if (w) reasons.push('no CI was found')

  const target = w?.integrationBranch ? `origin/${w.integrationBranch}` : ''
  if (target) reasons.push(`${w!.integrationBranch} is ahead of ${branch}`)
  return { contribute, doneWhen, target, reasons }
}

/** A valid branch name for the target field (the same shape the backend accepts), or blank. */
export const isValidTarget = (s: string) => !s.trim() || /^[\w][\w./-]{0,199}$/.test(s.trim())
