import type { RepoStats } from '../platform'
import { t } from '../i18n'

type LiveRun = NonNullable<RepoStats['ciLive']>[number]

/** "A @ main, B @ dev", or "A, B @ main" when every run is on the same branch. */
function list(runs: LiveRun[]): string {
  const at = (branch?: string) => (branch ? ` @ ${branch}` : '')
  const shared = runs.every((r) => r.branch === runs[0].branch)
  return shared ? runs.map((r) => r.name).join(', ') + at(runs[0].branch) : runs.map((r) => r.name + at(r.branch)).join(', ')
}

/** Lists the running and queued CI runs, one line each; undefined when there are none. */
export function ciTooltip(runs: LiveRun[] | undefined): string | undefined {
  const lines = ([['in_progress', 'status.ci.runningList'], ['queued', 'status.ci.queuedList']] as const).flatMap(([status, key]) => {
    const some = (runs ?? []).filter((r) => r.status === status)
    return some.length ? [t(key, { runs: list(some) })] : []
  })
  return lines.join('\n') || undefined
}
