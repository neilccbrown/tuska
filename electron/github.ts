import { execFile } from 'node:child_process'
import { resolveBinary } from './agent'

export interface RepoStats {
  /** Open issues (pull requests excluded), from the issues repo. */
  issues?: number
  /** CI workflow runs waiting to start / currently running, from the CI repo. */
  ciQueued?: number
  ciRunning?: number
  /** Why a figure is missing, keyed by figure name. */
  errors: Partial<Record<'issues' | 'ciQueued' | 'ciRunning', string>>
  issuesRepo?: string
  ciRepo?: string
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/

/** Extracts owner/repo from a GitHub remote URL (https, ssh:// or scp-style). Returns undefined for anything else. */
export function parseGitHubRepo(url: string | undefined): { owner: string; repo: string } | undefined {
  if (!url) return undefined
  const m =
    /^https?:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url.trim()) ??
    /^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url.trim())
  if (!m || !NAME.test(m[1]) || !NAME.test(m[2])) return undefined
  return { owner: m[1], repo: m[2] }
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 20000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)),
  )
}

/** GET from the GitHub API: via the `gh` CLI when available (uses the user's own login), else unauthenticated. */
async function ghGet(apiPath: string, query: Record<string, string>): Promise<any> {
  const gh = resolveBinary('gh')
  if (gh) {
    try {
      const args = ['api', '-X', 'GET', apiPath, ...Object.entries(query).flatMap(([k, v]) => ['-f', `${k}=${v}`])]
      return JSON.parse(await run(gh, args))
    } catch { /* fall through to a plain request */ }
  }
  const res = await fetch(`https://api.github.com/${apiPath}?${new URLSearchParams(query)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'future-ide' },
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.message ?? `GitHub returned ${res.status}`)
  return body
}

async function count(promise: Promise<any>): Promise<number> {
  const n = (await promise).total_count
  if (typeof n !== 'number') throw new Error('Unexpected response from GitHub')
  return n
}

/**
 * Counts open issues in `issuesUrl`'s repo and queued/running CI runs in `ciUrl`'s repo.
 * They're separate because for a fork, issues usually live upstream while CI runs on the fork.
 */
export async function getRepoStats(issuesUrl: string | undefined, ciUrl: string | undefined): Promise<RepoStats> {
  const issuesRepo = parseGitHubRepo(issuesUrl)
  const ciRepo = parseGitHubRepo(ciUrl)
  const stats: RepoStats = {
    errors: {},
    issuesRepo: issuesRepo && `${issuesRepo.owner}/${issuesRepo.repo}`,
    ciRepo: ciRepo && `${ciRepo.owner}/${ciRepo.repo}`,
  }
  const jobs: Promise<void>[] = []
  const job = (key: keyof RepoStats['errors'], p: Promise<number>) =>
    jobs.push(p.then((n) => void (stats[key] = n), (e) => void (stats.errors[key] = String(e?.message ?? e))))

  if (issuesRepo) {
    job('issues', count(ghGet('search/issues', { q: `repo:${issuesRepo.owner}/${issuesRepo.repo} is:issue is:open`, per_page: '1' })))
  }
  if (ciRepo) {
    const runs = `repos/${ciRepo.owner}/${ciRepo.repo}/actions/runs`
    job('ciQueued', count(ghGet(runs, { status: 'queued', per_page: '1' })))
    job('ciRunning', count(ghGet(runs, { status: 'in_progress', per_page: '1' })))
  }
  await Promise.all(jobs)
  return stats
}
