import { execFile } from 'node:child_process'
import { resolveBinary } from './agent'
import { buildEnv } from './env'
import { cancelsInProgress, readWorkflowAt } from './workflowConcurrency'

export interface RepoStats {
  /** Open issues (pull requests excluded), from the issues repo. */
  issues?: number
  /** CI workflow runs waiting to start / currently running, from the CI repo. */
  ciQueued?: number
  ciRunning?: number
  /** Why a figure is missing, keyed by figure name. */
  errors: Partial<Record<'issues' | 'ciQueued' | 'ciRunning' | 'ciLatest', string>>
  issuesRepo?: string
  ciRepo?: string
  /** True if the figures came via the user's own `gh` login; false if the (heavily rate-limited) anonymous API was used. */
  authenticated?: boolean
  /** When `authenticated` is false: why the user's `gh` login was not used. */
  anonymousReason?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
  /** The runs counted in ciQueued and ciRunning. */
  ciLive?: LiveRun[]
  /** Which host the figures came from, e.g. "GitHub" (set by forge.ts). */
  forge?: string
  /** The page listing the CI runs (set by forge.ts). */
  ciLink?: string
  /** The page listing the open issues (set by forge.ts). */
  issuesLink?: string
  /** Runs GitHub still lists as queued/running but that are too old to be real (see classifyRuns). Not counted above. */
  ciStale?: StaleRun[]
  /** CI's verdict on the planet's latest commit, when the caller supplied that commit. */
  ciLatest?: CommitCi
}

export interface LiveRun {
  name: string
  status: 'queued' | 'in_progress'
  branch?: string
}

export interface StaleRun {
  name: string
  status: 'queued' | 'in_progress'
  createdAt: string
  url: string
}

/** GitHub fails a job that has waited for a runner for 24h, so a run listed as queued/running for longer is stuck, not live. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000

/** Splits workflow runs into live ones (counted) and stuck ones (reported separately). */
export function classifyRuns(runs: any[], status: StaleRun['status'], now = Date.now()): { live: LiveRun[]; stale: StaleRun[] } {
  const live: LiveRun[] = []
  const stale: StaleRun[] = []
  for (const r of runs) {
    const created = Date.parse(r.created_at)
    if (Number.isFinite(created) && now - created > STALE_AFTER_MS) {
      stale.push({ name: String(r.name ?? r.display_title ?? 'workflow'), status, createdAt: String(r.created_at), url: String(r.html_url ?? '') })
    } else live.push({ name: String(r.label ?? r.name ?? r.display_title ?? 'workflow'), status, ...(r.head_branch ? { branch: String(r.head_branch) } : {}) })
  }
  return { live, stale }
}

// `.` and `..` match the character class but would be path segments in the API URL (repos/../../user).
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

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
    execFile(file, args, { timeout: 20000, maxBuffer: 64 * 1024 * 1024 /* 100 workflow runs is well over execFile's 1MB default */, env: { ...buildEnv('agent'), GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)),
  )
}

/** Why the user's own `gh` login could not be used, phrased for display (undefined when it was used). */
function whyNoGh(gh: string | undefined, err?: unknown): string {
  if (!gh) return 'the `gh` command was not found'
  const msg = String((err as any)?.message ?? err ?? '').trim()
  if (/auth login|not logged in|GH_TOKEN|authentication/i.test(msg)) return 'you are not signed in to `gh` (run `gh auth login`)'
  return `\`gh\` failed${msg ? `: ${msg.split('\n')[0].slice(0, 160)}` : ''}`
}

/** Identical requests made within this long share one answer, so tasks waiting on the same commit or branch cost one request. */
export const SHARE_MS = 10_000
const shared = new Map<string, { at: number; p: Promise<{ body: any; gh: boolean; why?: string }> }>()

/** GET from the GitHub API: via the `gh` CLI when available (uses the user's own login), else unauthenticated. */
export async function ghGet(apiPath: string, query: Record<string, string>, via?: { gh: boolean; why?: string }): Promise<any> {
  const key = `${apiPath}?${new URLSearchParams(query)}`
  const hit = shared.get(key)
  let p = hit && Date.now() - hit.at < SHARE_MS ? hit.p : undefined
  if (!p) {
    p = ghFetch(apiPath, query)
    const entry = { at: Date.now(), p }
    shared.set(key, entry)
    // Failures are not shared: the next caller should try again.
    p.catch(() => { if (shared.get(key) === entry) shared.delete(key) })
    if (shared.size > 200) for (const [k, v] of shared) if (Date.now() - v.at >= SHARE_MS) shared.delete(k)
  }
  const r = await p
  if (via) { via.gh = r.gh; via.why = r.why }
  return r.body
}

async function ghFetch(apiPath: string, query: Record<string, string>): Promise<{ body: any; gh: boolean; why?: string }> {
  const gh = resolveBinary('gh')
  let why: string
  if (gh) {
    try {
      const args = ['api', '-X', 'GET', apiPath, ...Object.entries(query).flatMap(([k, v]) => ['-f', `${k}=${v}`])]
      return { body: JSON.parse(await run(gh, args)), gh: true }
    } catch (e) { why = whyNoGh(gh, e) /* fall through to a plain request */ }
  } else why = whyNoGh(gh)
  const res = await fetch(`https://api.github.com/${apiPath}?${new URLSearchParams(query)}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'tuska' },
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => ({}))
  // Without a login the limit is tiny, so say why the login was not used rather than just reporting the limit.
  // The status travels with the error: the message ends with `why`, which may itself say "not found" (of the `gh` command).
  if (!res.ok) throw Object.assign(new Error(`${body.message ?? `GitHub returned ${res.status}`} (not using your GitHub login: ${why})`), { status: res.status })
  return { body, gh: false, why }
}

/**
 * POST to the GitHub API with a JSON body, through the `gh` CLI only: it writes on the user's behalf, so it needs their own
 * login (there is no anonymous fallback).
 */
export async function ghPost(apiPath: string, body: unknown): Promise<any> {
  const gh = resolveBinary('gh')
  if (!gh) throw new Error('This needs the `gh` command, signed in to GitHub (run `gh auth login`), but `gh` was not found.')
  return new Promise((resolve, reject) => {
    const child = execFile(gh, ['api', '-X', 'POST', apiPath, '--input', '-'], { timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: { ...buildEnv('agent'), GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
      if (err) {
        const msg = `${stderr}\n${stdout}`.trim() || err.message
        return reject(new Error(/auth login|not logged in|GH_TOKEN|authentication/i.test(msg) ? 'You are not signed in to `gh` (run `gh auth login`).' : msg))
      }
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Unexpected response from GitHub')) }
    })
    child.stdin?.on('error', () => { /* the process failed early; the callback reports why */ })
    child.stdin?.end(JSON.stringify(body))
  })
}

/** If `url` is a GitHub fork, the clone URL of the repository it was forked from (its direct parent); otherwise undefined. */
export async function findForkParent(url: string): Promise<string | undefined> {
  const r = parseGitHubRepo(url)
  if (!r) return undefined
  const body = await ghGet(`repos/${r.owner}/${r.repo}`, {})
  const parent = body?.fork ? body?.parent?.full_name : undefined
  if (typeof parent !== 'string') return undefined
  const p = parseGitHubRepo(`https://github.com/${parent}`)
  return p ? `https://github.com/${p.owner}/${p.repo}.git` : undefined
}

/**
 * Every repository the signed-in `gh` user can see: their own, those they collaborate on, and those of organisations they belong to.
 * Rejects if `gh` is missing or not signed in (there is no anonymous list).
 */
export async function listMyRepos(): Promise<{ fullName: string; url: string; description: string; private: boolean; fork: boolean }[]> {
  const gh = resolveBinary('gh')
  if (!gh) throw new Error('the `gh` command was not found')
  const out = await new Promise<string>((resolve, reject) =>
    execFile(gh, ['api', '--paginate', 'user/repos?per_page=100&affiliation=owner,collaborator,organization_member&sort=full_name',
      '--jq', '.[] | {fullName: .full_name, url: .clone_url, description: (.description // ""), private: .private, fork: .fork}'],
    { timeout: 120000, maxBuffer: 64 * 1024 * 1024, env: { ...buildEnv('agent'), GH_PROMPT_DISABLED: '1' } },
    (err, stdout, stderr) => (err ? reject(new Error(whyNoGh(gh, new Error(stderr.trim() || err.message)))) : resolve(stdout))))
  return out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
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
export async function getRepoStats(issuesUrl: string | undefined, ciUrl: string | undefined, latestSha?: string): Promise<RepoStats> {
  const issuesRepo = parseGitHubRepo(issuesUrl)
  const ciRepo = parseGitHubRepo(ciUrl)
  const stats: RepoStats = {
    errors: {},
    issuesRepo: issuesRepo && `${issuesRepo.owner}/${issuesRepo.repo}`,
    ciRepo: ciRepo && `${ciRepo.owner}/${ciRepo.repo}`,
  }
  const jobs: Promise<void>[] = []
  const via: { gh: boolean; why?: string } = { gh: false }
  const job = (key: 'issues' | 'ciQueued' | 'ciRunning', p: Promise<number>) =>
    jobs.push(p.then((n) => void (stats[key] = n), (e) => void (stats.errors[key] = String(e?.message ?? e))))

  if (issuesRepo) {
    job('issues', count(ghGet('search/issues', { q: `repo:${issuesRepo.owner}/${issuesRepo.repo} is:issue is:open`, per_page: '1' }, via)))
  }
  if (ciRepo) {
    const runsPath = `repos/${ciRepo.owner}/${ciRepo.repo}/actions/runs`
    // GitHub's `queued` filter misses runs held by a concurrency group ('pending') or awaiting approval ('waiting').
    const ci = (key: 'ciQueued' | 'ciRunning', status: StaleRun['status'], apiStatuses: string[]) =>
      job(key, Promise.all(apiStatuses.map((s) => ghGet(runsPath, { status: s, per_page: '100' }, via).then((body) => {
        if (!Array.isArray(body?.workflow_runs)) throw new Error('Unexpected response from GitHub')
        const { live, stale } = classifyRuns(body.workflow_runs, status)
        if (stale.length) stats.ciStale = [...(stats.ciStale ?? []), ...stale]
        if (live.length) stats.ciLive = [...(stats.ciLive ?? []), ...live]
        return live.length
      }))).then((ns) => ns.reduce((a, b) => a + b, 0)))
    ci('ciQueued', 'queued', ['queued', 'pending', 'waiting'])
    ci('ciRunning', 'in_progress', ['in_progress'])
    // With no local checkout to say which commit matters (e.g. the upstream repo), judge the default branch's head.
    const sha = latestSha ?? (async () => {
      const info = await ghGet(`repos/${ciRepo.owner}/${ciRepo.repo}`, {}, via)
      if (typeof info?.default_branch !== 'string') throw new Error('Unexpected response from GitHub')
      const head = await ghGet(`repos/${ciRepo.owner}/${ciRepo.repo}/commits/${encodeURIComponent(info.default_branch)}`, {}, via)
      if (typeof head?.sha !== 'string') throw new Error('Unexpected response from GitHub')
      return head.sha as string
    })()
    {
      jobs.push(Promise.resolve(sha).then((s) => getCommitCi(ciUrl, s)).then((v) => void (stats.ciLatest = v), (e) => void (stats.errors.ciLatest = String(e?.message ?? e))))
    }
  }
  await Promise.all(jobs)
  if (jobs.length) {
    stats.authenticated = via.gh
    if (!via.gh && via.why) stats.anonymousReason = via.why
  }
  return stats
}

/** CI's verdict on one commit: no runs at all, some still going, all passed, or at least one failed. */
export interface CommitCi {
  state: 'none' | 'pending' | 'passed' | 'failed'
  runs: number
  /** Name of a failed workflow, when state is 'failed'. */
  failedName?: string
  /** Link to the failed run on GitHub. */
  failedUrl?: string
  /** Runs still queued or in progress (the ones being waited on), when state is 'pending'. */
  pendingRuns?: { name: string; url?: string }[]
  /** False if this was answered through the (heavily rate-limited) anonymous API rather than the user's `gh` login. */
  authenticated?: boolean
}

const OK_CONCLUSIONS = ['success', 'skipped', 'neutral']

/**
 * A run cancelled because a newer commit started the same workflow (concurrency) was not a failure. Stand in the newest
 * later run of that workflow on that branch for it, so the verdict follows the commit that superseded this one.
 * `branchRuns` are recent runs on the same branch(es); a cancelled run with nothing newer is a real cancellation.
 */
/**
 * Whether this workflow evidently lets runs overlap and finish: some run of it on the branch completed fine even though a
 * newer run of it had already started. Where a newer run cancels the older one that cannot happen. This is the guess used
 * when the workflow file could not be read (see `cancelKey`).
 */
function runsOverlapToCompletion(r: any, branchRuns: any[]): boolean {
  const same = branchRuns.filter((o) => o.workflow_id === r.workflow_id && o.head_branch === r.head_branch)
  return same.some((x) => x.status === 'completed' && OK_CONCLUSIONS.includes(x.conclusion) && x.conclusion !== 'skipped'
    && same.some((y) => y.head_sha !== x.head_sha && Date.parse(y.created_at) > Date.parse(x.created_at) && Date.parse(y.created_at) < Date.parse(x.updated_at)))
}

/** The later runs of the same workflow on the same branch, other commits only, newest first. */
function laterRuns(r: any, branchRuns: any[]): any[] {
  const created = Date.parse(r.created_at)
  return branchRuns
    .filter((o) => o.workflow_id === r.workflow_id && o.head_branch === r.head_branch && o.head_sha !== r.head_sha && Date.parse(o.created_at) > created)
    .sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at))
}

/**
 * Names the workflow file a run belongs to, as of the commit of the run that followed it. Whether that newer run cancels
 * the older one is up to the newer run's own concurrency setting, so that is the file to ask (see `cancelsByRun`).
 */
export const cancelKey = (newer: any): string => `${newer.head_sha}:${newer.path}`

/**
 * A run cancelled because a newer commit started the same workflow (concurrency) was not a failure. Stand in the newest
 * later run of that workflow on that branch for it, so the verdict follows the commit that superseded this one.
 * `branchRuns` are recent runs on the same branch(es); a cancelled run with nothing newer is a real cancellation.
 * `cancels` says, per `cancelKey`, whether the newer run's workflow file cancels runs in progress: a failed run is only
 * taken as killed by a newer run when it does. Where that is unknown the run history is used to guess.
 */
export function resolveSuperseded(runs: any[], branchRuns: any[], movedOn: ReadonlySet<string> = new Set(), cancels: ReadonlyMap<string, boolean | undefined> = new Map()): any[] {
  return runs.map((r) => {
    if (r.status !== 'completed' || OK_CONCLUSIONS.includes(r.conclusion)) return r
    const ended = Date.parse(r.updated_at)
    const later = laterRuns(r, branchRuns)
    // A run that ended 'failure' after a newer run had already started was most likely killed by that run's concurrency
    // group (a step dies when the runner is cancelled), so it is superseded too; a failure from before then is real.
    if (r.conclusion !== 'cancelled') {
      if (!later.some((o) => Date.parse(o.created_at) <= ended)) return r
      const next = later[later.length - 1] // the run that started right after this one, which is the one that would cancel it
      const known = cancels.get(cancelKey(next))
      if (known === false || (known === undefined && runsOverlapToCompletion(r, branchRuns))) return r
    }
    if (later[0]) return later[0]
    // The branch has moved past this commit but its newer run is not listed yet (GitHub is slow to show it): a cancellation
    // is most likely the newer push's doing, so keep waiting rather than report a failure.
    if (r.conclusion === 'cancelled' && movedOn.has(r.head_branch)) return { ...r, status: 'queued', conclusion: null }
    return r
  })
}

export function classifyCommitRuns(runs: any[], branchRuns: any[] = [], movedOn: ReadonlySet<string> = new Set(), cancels: ReadonlyMap<string, boolean | undefined> = new Map()): CommitCi {
  runs = resolveSuperseded(runs, branchRuns, movedOn, cancels)
  if (!runs.length) return { state: 'none', runs: 0 }
  const failed = runs.find((r) => r.status === 'completed' && !OK_CONCLUSIONS.includes(r.conclusion))
  if (failed) return { state: 'failed', runs: runs.length, failedName: String(failed.name ?? failed.display_title ?? 'workflow'), ...(typeof failed.html_url === 'string' && /^https:\/\//.test(failed.html_url) ? { failedUrl: failed.html_url } : {}) }
  const waiting = runs.filter((r) => r.status !== 'completed')
  if (waiting.length) {
    const pendingRuns = waiting.map((r) => ({ name: String(r.name ?? r.display_title ?? 'workflow'), ...(typeof r.html_url === 'string' && /^https:\/\//.test(r.html_url) ? { url: r.html_url } : {}) }))
    return { state: 'pending', runs: runs.length, pendingRuns }
  }
  return { state: 'passed', runs: runs.length }
}

/** What the default branch's head says about a set of commits whose own CI failed. */
export interface DefaultBranchCi {
  /** CI's verdict on the default branch's head. */
  ci: CommitCi
  /** The asked-about commits that the head includes (so a green head vouches for them). */
  contained: string[]
  /** False if this was answered through the (heavily rate-limited) anonymous API rather than the user's `gh` login. */
  authenticated?: boolean
}

/**
 * One look at the default branch for many commits at once: its head's CI, and (only when that has passed, since otherwise
 * it vouches for nothing) which of `shas` it includes. A failed commit that a later green main contains was fixed or flaky.
 */
export async function getDefaultBranchCi(ciUrl: string | undefined, shas: unknown): Promise<DefaultBranchCi | undefined> {
  if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !/^[0-9a-f]{7,64}$/i.test(s))) throw new Error('Invalid commit')
  const repo = parseGitHubRepo(ciUrl)
  if (!repo || !shas.length) return undefined
  const via = { gh: false }
  const info = await ghGet(`repos/${repo.owner}/${repo.repo}`, {}, via)
  if (typeof info?.default_branch !== 'string') throw new Error('Unexpected response from GitHub')
  const head = await ghGet(`repos/${repo.owner}/${repo.repo}/commits/${encodeURIComponent(info.default_branch)}`, {}, via)
  if (typeof head?.sha !== 'string') throw new Error('Unexpected response from GitHub')
  const ci = await getCommitCi(ciUrl, head.sha)
  if (ci.state !== 'passed') return { ci, contained: [], authenticated: via.gh }
  const contained: string[] = []
  for (const sha of new Set(shas as string[])) {
    // 'ahead' / 'identical': the head has everything `sha` has. 'diverged' or 'behind' (or an unknown commit): it does not.
    const cmp = await ghGet(`repos/${repo.owner}/${repo.repo}/compare/${sha}...${head.sha}`, { per_page: '1' }, via).catch(() => undefined)
    if (cmp?.status === 'ahead' || cmp?.status === 'identical') contained.push(sha)
  }
  return { ci, contained, authenticated: via.gh }
}

const RUNS_PAGE = 100

/**
 * CI's verdict on several commits of one repo with a single listing of its recent workflow runs, however many commits
 * are asked about. A commit is answered from that listing only when the listing certainly holds all of its runs and none
 * of them failed; otherwise (no runs seen, runs possibly cut off, or a failure that may be superseded) it gets the full
 * per-commit lookup, so a missing run is never mistaken for "no CI".
 */
export async function getCommitsCi(ciUrl: string | undefined, shas: unknown): Promise<Record<string, CommitCi>> {
  if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !/^[0-9a-f]{7,64}$/i.test(s))) throw new Error('Invalid commit')
  const unique = [...new Set(shas as string[])]
  const out: Record<string, CommitCi> = {}
  const repo = parseGitHubRepo(ciUrl)
  if (!repo) { for (const sha of unique) out[sha] = { state: 'none', runs: 0 }; return out }
  const via = { gh: false }
  const body = await ghGet(`repos/${repo.owner}/${repo.repo}/actions/runs`, { per_page: String(RUNS_PAGE) }, via)
  if (!Array.isArray(body?.workflow_runs)) throw new Error('Unexpected response from GitHub')
  const runs: any[] = body.workflow_runs
  const oldest = Math.min(...runs.map((r) => Date.parse(r.created_at)).filter(Number.isFinite))
  const cutOff = runs.length >= RUNS_PAGE
  for (const sha of unique) {
    const mine = runs.filter((r) => typeof r.head_sha === 'string' && r.head_sha.toLowerCase().startsWith(sha.toLowerCase()))
    // A commit's runs are created together; if the listing is full, any run as old as its oldest entry may have siblings beyond it.
    const complete = mine.length > 0 && (!cutOff || mine.every((r) => Date.parse(r.created_at) > oldest))
    if (complete) {
      const ci = classifyCommitRuns(mine)
      if (ci.state !== 'failed') { out[sha] = { ...ci, authenticated: via.gh }; continue }
    }
    out[sha] = await getCommitCi(ciUrl, sha)
  }
  return out
}

/** The workflow runs for one commit in `ciUrl`'s repo. A repo that is not on GitHub has no CI we can see ('none'). */
export async function getCommitCi(ciUrl: string | undefined, sha: unknown): Promise<CommitCi> {
  if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Invalid commit')
  const repo = parseGitHubRepo(ciUrl)
  if (!repo) return { state: 'none', runs: 0 }
  const via = { gh: false }
  const body = await ghGet(`repos/${repo.owner}/${repo.repo}/actions/runs`, { head_sha: sha, per_page: '100' }, via)
  if (!Array.isArray(body?.workflow_runs)) throw new Error('Unexpected response from GitHub')
  const runs: any[] = body.workflow_runs
  let branchRuns: any[] = []
  const movedOn = new Set<string>()
  const unsuccessful = runs.filter((r) => r.status === 'completed' && !OK_CONCLUSIONS.includes(r.conclusion) && typeof r.head_branch === 'string')
  for (const branch of new Set(unsuccessful.map((r) => r.head_branch as string))) {
    // If this lookup fails (e.g. a rate limit) let the error propagate so the caller retries: swallowing it would make a
    // superseded run look like a real cancellation, and CI would be reported as failed.
    const b = await ghGet(`repos/${repo.owner}/${repo.repo}/actions/runs`, { branch, per_page: '100' }, via)
    if (!Array.isArray(b?.workflow_runs)) throw new Error('Unexpected response from GitHub')
    branchRuns.push(...b.workflow_runs)
    const head = await ghGet(`repos/${repo.owner}/${repo.repo}/commits/${encodeURIComponent(branch)}`, {}, via)
    if (typeof head?.sha !== 'string') throw new Error('Unexpected response from GitHub')
    if (head.sha.toLowerCase() !== sha.toLowerCase() && !head.sha.toLowerCase().startsWith(sha.toLowerCase())) movedOn.add(branch)
  }
  // For each failed run that a newer run may have killed, ask the newer run's workflow file (from the local checkout) whether it cancels.
  const cancels = new Map<string, boolean | undefined>()
  for (const r of unsuccessful) {
    if (r.conclusion === 'cancelled') continue
    const later = laterRuns(r, branchRuns)
    const next = later[later.length - 1]
    if (!next || typeof next.path !== 'string' || typeof ciUrl !== 'string' || cancels.has(cancelKey(next))) continue
    const text = await readWorkflowAt(ciUrl, next.head_sha, next.path)
    cancels.set(cancelKey(next), text === undefined ? undefined : cancelsInProgress(text))
  }
  return { ...classifyCommitRuns(runs, branchRuns, movedOn, cancels), authenticated: via.gh }
}

/** One CI run as listed for the user to pick from. */
export interface CiRun {
  id: string
  /** The workflow (GitHub) or pipeline (GitLab). */
  name: string
  /** What the run was for, usually the commit or pull request title. */
  title?: string
  url: string
  state: 'passed' | 'failed' | 'pending' | 'cancelled' | 'skipped'
  branch?: string
  sha?: string
  createdAt: string
}

export interface CiRunList {
  /** Which host answered, e.g. "GitHub" (set by forge.ts). */
  forge?: string
  /** Display name of the project, e.g. "owner/repo". */
  project: string
  runs: CiRun[]
  hasMore: boolean
  /** False if answered through the (heavily rate-limited) anonymous API. */
  authenticated?: boolean
  /** The command that signs in to this host. */
  signIn?: string
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
}

export const CI_PAGE_SIZE = 20

/** Converts GitHub-shaped workflow runs into `CiRun`s, skipping entries without an id or a web link. */
export function mapCiRuns(runs: any[]): CiRun[] {
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  return runs.flatMap((r) => {
    if (!r || r.id === undefined || typeof r.html_url !== 'string' || !/^https?:\/\//.test(r.html_url)) return []
    const state: CiRun['state'] = r.status !== 'completed' ? 'pending'
      : r.conclusion === 'success' ? 'passed'
      : r.conclusion === 'cancelled' ? 'cancelled'
      : OK_CONCLUSIONS.includes(r.conclusion) ? 'skipped'
      : 'failed'
    return [{ id: String(r.id), name: text(r.name) ?? text(r.display_title) ?? 'workflow', title: text(r.display_title), url: r.html_url, state, branch: text(r.head_branch), sha: text(r.head_sha), createdAt: String(r.created_at ?? '') }]
  })
}

/** The most recent workflow runs of `ciUrl`'s repo, newest first. */
export async function listCiRuns(ciUrl: string, page: number): Promise<CiRunList> {
  const repo = parseGitHubRepo(ciUrl)
  if (!repo) throw new Error('Not a GitHub repository')
  const via = { gh: false }
  const body = await ghGet(`repos/${repo.owner}/${repo.repo}/actions/runs`, { per_page: String(CI_PAGE_SIZE), page: String(page) }, via)
  if (!Array.isArray(body?.workflow_runs)) throw new Error('Unexpected response from GitHub')
  return {
    project: `${repo.owner}/${repo.repo}`,
    runs: mapCiRuns(body.workflow_runs),
    hasMore: typeof body.total_count === 'number' && page * CI_PAGE_SIZE < body.total_count,
    authenticated: via.gh,
    signIn: 'gh auth login',
  }
}

/** A pull (or merge) request that contains a commit. */
export interface CommitPr {
  url: string
  number: number
}

/** The first usable pull request in a forge's answer, or undefined. Only https links are kept, since the UI links to them. */
export function firstPr(list: unknown, urlKey: string, numberKey: string): CommitPr | undefined {
  if (!Array.isArray(list)) return undefined
  for (const p of list) {
    if (typeof p?.[urlKey] === 'string' && /^https:\/\//.test(p[urlKey]) && Number.isInteger(p[numberKey])) return { url: p[urlKey], number: p[numberKey] }
  }
  return undefined
}

/** The pull request each of `shas` is part of in `prUrl`'s repo (any state), if there is one. Rejects if GitHub can't be asked. */
export async function getCommitsPrs(prUrl: string | undefined, shas: unknown): Promise<Record<string, CommitPr | null>> {
  if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !/^[0-9a-f]{7,64}$/i.test(s))) throw new Error('Invalid commit')
  const out: Record<string, CommitPr | null> = {}
  const repo = parseGitHubRepo(prUrl)
  for (const sha of new Set(shas as string[])) {
    if (!repo) { out[sha] = null; continue }
    // A commit GitHub doesn't know (not pushed there yet) answers 404/422: no pull request, not a failure.
    const list = await ghGet(`repos/${repo.owner}/${repo.repo}/commits/${sha}/pulls`, { per_page: '10' }).catch((e) => {
      if (e?.status === 404 || e?.status === 422) return []
      throw e
    })
    out[sha] = firstPr(list, 'html_url', 'number') ?? null
  }
  return out
}
