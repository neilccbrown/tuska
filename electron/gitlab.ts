/**
 * GitLab (gitlab.com or self-hosted): open-issue and CI figures, through the user's own `glab` login when there is one
 * and the anonymous API otherwise. GitLab pipelines are mapped onto the same "run" shape GitHub's workflow runs have,
 * so the classification rules (stuck runs, runs superseded by a newer push) are shared with github.ts.
 */
import { execFile } from 'node:child_process'
import { resolveBinary } from './agent'
import { buildEnv } from './env'
import { parseRemote, type Remote } from './detect'
import { CI_PAGE_SIZE, classifyCommitRuns, classifyRuns, firstPr, mapCiRuns, type CiRunList, type CommitCi, type CommitPr, type DefaultBranchCi, type RepoStats, type StaleRun } from './github'

/** A GitLab project: where its API is, and its "group/subgroup/project" path. */
export type GitLabRepo = Remote

/** The project a remote URL names. Whether the host really is a GitLab is decided elsewhere (see detect.ts). */
export function parseGitLabRepo(url: string | undefined): GitLabRepo | undefined {
  return parseRemote(url)
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 20000, maxBuffer: 64 * 1024 * 1024, env: { ...buildEnv('agent'), NO_PROMPT: '1' } }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || stdout.trim() || err.message)) : resolve(stdout)),
  )
}

/** Why the user's own `glab` login could not be used, phrased for display. */
function whyNoGlab(glab: string | undefined, host: string, err?: unknown): string {
  if (!glab) return 'the `glab` command was not found'
  const msg = String((err as any)?.message ?? err ?? '').trim()
  if (/401|unauthorized|auth login|not logged in|GITLAB_TOKEN|authentication/i.test(msg)) return `you are not signed in to \`glab\` (run \`glab auth login --hostname ${host}\`)`
  return `\`glab\` failed${msg ? `: ${msg.split('\n')[0].slice(0, 160)}` : ''}`
}

/** Identical requests made within this long share one answer, so tasks waiting on the same commit cost one request. */
export const GITLAB_SHARE_MS = 10_000
type Answer = { body: any; glab: boolean; why?: string }
const shared = new Map<string, { at: number; p: Promise<Answer> }>()

/** Forgets the answers being shared (for tests). */
export function forgetShared() { shared.clear() }

/** GET from a GitLab API: via `glab` when it works (the user's own login), else unauthenticated. */
export async function glGet(repo: Pick<GitLabRepo, 'base' | 'host'>, apiPath: string, query: Record<string, string> | [string, string][] = {}, via?: { glab: boolean; why?: string }): Promise<any> {
  const qs = new URLSearchParams(query).toString()
  const endpoint = qs ? `${apiPath}?${qs}` : apiPath
  const key = `${repo.base}/${endpoint}`
  const hit = shared.get(key)
  let p = hit && Date.now() - hit.at < GITLAB_SHARE_MS ? hit.p : undefined
  if (!p) {
    p = glFetch(repo, endpoint)
    const entry = { at: Date.now(), p }
    shared.set(key, entry)
    p.catch(() => { if (shared.get(key) === entry) shared.delete(key) }) // failures are not shared
    if (shared.size > 200) for (const [k, v] of shared) if (Date.now() - v.at >= GITLAB_SHARE_MS) shared.delete(k)
  }
  const r = await p
  if (via) { via.glab = r.glab; via.why = r.why }
  return r.body
}

async function glFetch(repo: Pick<GitLabRepo, 'base' | 'host'>, endpoint: string): Promise<Answer> {
  const glab = resolveBinary('glab')
  let why: string
  if (glab) {
    try {
      return { body: JSON.parse(await run(glab, ['api', '--hostname', repo.host, endpoint])), glab: true }
    } catch (e) { why = whyNoGlab(glab, repo.host, e) /* fall through to a plain request */ }
  } else why = whyNoGlab(glab, repo.host)
  const res = await fetch(`${repo.base}/api/v4/${endpoint}`, {
    headers: { accept: 'application/json', 'user-agent': 'tuska' },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  const body: any = await res.json().catch(() => ({}))
  // The status travels with the error: the message ends with `why`, which may itself say "not found" (of the `glab` command).
  if (!res.ok) throw Object.assign(new Error(`${body.message ?? body.error ?? `GitLab returned ${res.status}`} (not using your GitLab login: ${why})`), { status: res.status })
  return { body, glab: false, why }
}

const enc = encodeURIComponent
const projectApi = (r: GitLabRepo) => `projects/${enc(r.path)}`

const FINISHED: Record<string, string | null> = { success: 'success', failed: 'failure', canceled: 'cancelled', skipped: 'skipped', manual: 'neutral' }

/** Presents a GitLab pipeline in the shape of a GitHub workflow run, so github.ts's classification applies to it. */
export function pipelineAsRun(p: any): any {
  const finished = typeof p?.status === 'string' && p.status in FINISHED
  return {
    id: p?.id,
    name: `Pipeline #${p?.id}${p?.ref ? ` (${p.ref})` : ''}`,
    // The name without the branch, for where the branch is shown separately.
    label: `Pipeline #${p?.id}`,
    status: finished ? 'completed' : p?.status === 'running' ? 'in_progress' : 'queued',
    conclusion: finished ? FINISHED[p.status] : null,
    created_at: p?.created_at,
    updated_at: p?.updated_at,
    html_url: p?.web_url,
    head_sha: p?.sha,
    head_branch: p?.ref,
    // GitLab has no workflows; pipelines from the same trigger (push, merge request, schedule) stand in for one.
    workflow_id: p?.source ?? 'pipeline',
  }
}

function pipelines(body: any): any[] {
  if (!Array.isArray(body)) throw new Error('Unexpected response from GitLab')
  return body.map(pipelineAsRun)
}

/** Open issues in `issuesUrl`'s project and queued/running pipelines in `ciUrl`'s project. */
export async function getRepoStats(issuesUrl: string | undefined, ciUrl: string | undefined, latestSha?: string): Promise<RepoStats> {
  const issuesRepo = parseGitLabRepo(issuesUrl)
  const ciRepo = parseGitLabRepo(ciUrl)
  const stats: RepoStats = { errors: {}, issuesRepo: issuesRepo?.path, ciRepo: ciRepo?.path }
  const jobs: Promise<void>[] = []
  const via = { glab: false, why: undefined as string | undefined }
  const job = (key: 'issues' | 'ciQueued' | 'ciRunning', p: Promise<number>) =>
    jobs.push(p.then((n) => void (stats[key] = n), (e) => void (stats.errors[key] = String(e?.message ?? e))))

  if (issuesRepo) {
    job('issues', glGet(issuesRepo, `${projectApi(issuesRepo)}/issues_statistics`, { scope: 'all' }, via).then((body) => {
      const n = body?.statistics?.counts?.opened
      if (typeof n !== 'number') throw new Error('Unexpected response from GitLab')
      return n
    }))
  }
  if (ciRepo) {
    // "queued" = pipelines waiting to start; "running" = those with a job executing.
    const ci = (key: 'ciQueued' | 'ciRunning', gitlabStatus: string, status: StaleRun['status']) =>
      job(key, glGet(ciRepo, `${projectApi(ciRepo)}/pipelines`, { status: gitlabStatus, per_page: '100' }, via).then((body) => {
        const { live, stale } = classifyRuns(pipelines(body), status)
        if (stale.length) stats.ciStale = [...(stats.ciStale ?? []), ...stale]
        if (live.length) stats.ciLive = [...(stats.ciLive ?? []), ...live]
        return live.length
      }))
    ci('ciQueued', 'pending', 'queued')
    ci('ciRunning', 'running', 'in_progress')
    if (latestSha) jobs.push(getCommitCi(ciUrl, latestSha).then((v) => void (stats.ciLatest = v), (e) => void (stats.errors.ciLatest = String(e?.message ?? e))))
  }
  await Promise.all(jobs)
  if (jobs.length) {
    stats.authenticated = via.glab
    if (!via.glab && via.why) stats.anonymousReason = via.why
  }
  return stats
}

/** The most recent pipelines of `ciUrl`'s project, newest first. */
export async function listCiRuns(ciUrl: string, page: number): Promise<CiRunList> {
  const repo = parseGitLabRepo(ciUrl)
  if (!repo) throw new Error('Not a GitLab repository')
  const via = { glab: false }
  const body = await glGet(repo, `${projectApi(repo)}/pipelines`, { per_page: String(CI_PAGE_SIZE), page: String(page) }, via)
  return {
    project: repo.path,
    runs: mapCiRuns(pipelines(body)),
    // The total is in a response header, which the CLI does not show; a full page may be followed by another.
    hasMore: body.length >= CI_PAGE_SIZE,
    authenticated: via.glab,
    signIn: `glab auth login --hostname ${repo.host}`,
  }
}

const SHA = /^[0-9a-f]{7,64}$/i
const checkShas = (shas: unknown): string[] => {
  if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !SHA.test(s))) throw new Error('Invalid commit')
  return shas as string[]
}

/** GitLab's pipeline filter wants the full commit id; abbreviations are expanded first. */
async function fullSha(repo: GitLabRepo, sha: string, via: { glab: boolean }): Promise<string> {
  if (sha.length >= 40) return sha
  const commit = await glGet(repo, `${projectApi(repo)}/repository/commits/${enc(sha)}`, {}, via)
  if (typeof commit?.id !== 'string') throw new Error('Unexpected response from GitLab')
  return commit.id
}

/** The pipelines for one commit. A project not on GitLab has no CI we can see ('none'). */
export async function getCommitCi(ciUrl: string | undefined, sha: unknown): Promise<CommitCi> {
  if (typeof sha !== 'string' || !SHA.test(sha)) throw new Error('Invalid commit')
  const repo = parseGitLabRepo(ciUrl)
  if (!repo) return { state: 'none', runs: 0 }
  const via = { glab: false }
  const full = await fullSha(repo, sha, via).catch((e) => {
    // A commit the project does not have (yet) has no pipelines.
    if (e?.status === 404) return undefined
    throw e
  })
  if (!full) return { state: 'none', runs: 0, authenticated: via.glab }
  const runs = pipelines(await glGet(repo, `${projectApi(repo)}/pipelines`, { sha: full, per_page: '100' }, via))
  const branchRuns: any[] = []
  const movedOn = new Set<string>()
  const unsuccessful = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'success' && r.conclusion !== 'skipped' && r.conclusion !== 'neutral')
  // Merge request pipelines run on refs/merge-requests/N/head, which is not a branch that can move on.
  for (const branch of new Set(unsuccessful.map((r) => r.head_branch as string).filter((b) => typeof b === 'string' && !b.startsWith('refs/')))) {
    // A failed lookup (e.g. a rate limit) propagates so the caller retries: swallowing it would make a superseded
    // pipeline look like a real cancellation.
    branchRuns.push(...pipelines(await glGet(repo, `${projectApi(repo)}/pipelines`, { ref: branch, per_page: '100' }, via)))
    try {
      const head = await glGet(repo, `${projectApi(repo)}/repository/branches/${enc(branch)}`, {}, via)
      if (typeof head?.commit?.id !== 'string') throw new Error('Unexpected response from GitLab')
      if (head.commit.id.toLowerCase() !== full.toLowerCase()) movedOn.add(branch)
    } catch (e: any) {
      if (e?.status !== 404) throw e // a deleted branch cannot have moved on
    }
  }
  return { ...classifyCommitRuns(runs, branchRuns, movedOn), authenticated: via.glab }
}

/** CI's verdict on several commits of one project. */
export async function getCommitsCi(ciUrl: string | undefined, shas: unknown): Promise<Record<string, CommitCi>> {
  const unique = [...new Set(checkShas(shas))]
  const out: Record<string, CommitCi> = {}
  for (const sha of unique) out[sha] = await getCommitCi(ciUrl, sha)
  return out
}

/** The default branch's head CI, and which of `shas` it includes (a green head vouches for the failed commits it contains). */
export async function getDefaultBranchCi(ciUrl: string | undefined, shas: unknown): Promise<DefaultBranchCi | undefined> {
  const list = checkShas(shas)
  const repo = parseGitLabRepo(ciUrl)
  if (!repo || !list.length) return undefined
  const via = { glab: false }
  const info = await glGet(repo, projectApi(repo), {}, via)
  if (typeof info?.default_branch !== 'string') throw new Error('Unexpected response from GitLab')
  const head = await glGet(repo, `${projectApi(repo)}/repository/commits/${enc(info.default_branch)}`, {}, via)
  if (typeof head?.id !== 'string') throw new Error('Unexpected response from GitLab')
  const ci = await getCommitCi(ciUrl, head.id)
  if (ci.state !== 'passed') return { ci, contained: [], authenticated: via.glab }
  const contained: string[] = []
  for (const sha of new Set(list)) {
    // The head includes `sha` exactly when their merge base is `sha` itself. An unknown commit is not included.
    const base = await glGet(repo, `${projectApi(repo)}/repository/merge_base`, [['refs[]', sha], ['refs[]', head.id]], via).catch(() => undefined)
    if (typeof base?.id === 'string' && base.id.toLowerCase().startsWith(sha.toLowerCase())) contained.push(sha)
  }
  return { ci, contained, authenticated: via.glab }
}

/** The merge request each of `shas` is part of in `prUrl`'s project (any state), if there is one. Rejects if GitLab can't be asked. */
export async function getCommitsPrs(prUrl: string | undefined, shas: unknown): Promise<Record<string, CommitPr | null>> {
  const unique = [...new Set(checkShas(shas))]
  const out: Record<string, CommitPr | null> = {}
  const repo = parseGitLabRepo(prUrl)
  for (const sha of unique) {
    if (!repo) { out[sha] = null; continue }
    const list = await glGet(repo, `${projectApi(repo)}/repository/commits/${enc(sha)}/merge_requests`, {}).catch((e) => {
      if (e?.status === 404) return []
      throw e
    })
    out[sha] = firstPr(list, 'web_url', 'iid') ?? null
  }
  return out
}
