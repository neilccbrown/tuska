/**
 * GitLab (gitlab.com or self-hosted): open-issue and CI figures, with the user's own access when they have signed in to
 * that GitLab from Tuska (gitlabAuth.ts), else through their `glab` login when there is one, else the anonymous API.
 * GitLab pipelines are mapped onto the same "run" shape GitHub's workflow runs have, so the classification rules (stuck
 * runs, runs superseded by a newer push) are shared with github.ts.
 */
import { execFile } from 'node:child_process'
import { resolveBinary } from './agent'
import { buildEnv } from './env'
import { parseRemote, type Remote } from './detect'
import { authGeneration, gitlabToken, gitlabTokenRejected } from './gitlabAuth'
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

/** Identical requests made within this long share one answer, so tasks waiting on the same commit cost one request. */
export const GITLAB_SHARE_MS = 10_000
type Answer = { body: any; auth: boolean; why?: string }
/** How a request was answered: `auth` if with the user's own access; else `why` not. */
export type Via = { auth: boolean; why?: string }
const shared = new Map<string, { at: number; p: Promise<Answer> }>()

/** Forgets the answers being shared (for tests). */
export function forgetShared() { shared.clear() }

/** GET from a GitLab API: with the user's sign-in or `glab` login when either works, else unauthenticated. */
export async function glGet(repo: Pick<GitLabRepo, 'base' | 'host'>, apiPath: string, query: Record<string, string> | [string, string][] = {}, via?: Via): Promise<any> {
  const qs = new URLSearchParams(query).toString()
  const endpoint = qs ? `${apiPath}?${qs}` : apiPath
  // Signing in or out changes the answers, so answers from before are not shared after.
  const key = `${authGeneration()} ${repo.base}/${endpoint}`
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
  if (via) { via.auth = r.auth; via.why = r.why }
  return r.body
}

function apiFetch(repo: Pick<GitLabRepo, 'base'>, endpoint: string, token?: string, accept = 'application/json') {
  return fetch(`${repo.base}/api/v4/${endpoint}`, {
    // The token goes only to the GitLab that issued it, and never along a redirect.
    headers: { accept, 'user-agent': 'tuska', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
}

/** Turns a response into an answer, or an error that carries the HTTP status. */
async function answer(res: Response, auth: boolean, why?: string): Promise<Answer> {
  const body: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = `${body.message ?? body.error ?? `GitLab returned ${res.status}`}${auth ? '' : ` (${why})`}`
    throw Object.assign(new Error(msg), { status: res.status })
  }
  return { body, auth, ...(auth ? {} : { why }) }
}

async function glFetch(repo: Pick<GitLabRepo, 'base' | 'host'>, endpoint: string): Promise<Answer> {
  // The interface finds the GitLab to offer a sign-in for in this text (see signInHostIn in src/model/gitlab.ts).
  let why = `not signed in to ${repo.base}`
  let token = await gitlabToken(repo.base).catch(() => undefined)
  if (token) {
    let res = await apiFetch(repo, endpoint, token)
    if (res.status === 401) {
      token = await gitlabTokenRejected(repo.base, token).catch(() => undefined)
      if (token) res = await apiFetch(repo, endpoint, token)
    }
    if (token && res.status !== 401) return answer(res, true)
    why = `not signed in to ${repo.base}: the sign-in ran out`
  }
  const glab = resolveBinary('glab')
  if (glab) {
    try {
      return { body: JSON.parse(await run(glab, ['api', '--hostname', repo.host, endpoint])), auth: true }
    } catch { /* not signed in to glab either: a plain request */ }
  }
  return answer(await apiFetch(repo, endpoint), false, why)
}

/**
 * POST to a GitLab API with a JSON body, through the `glab` CLI only. It writes on the user's behalf, and the in-app
 * sign-in is deliberately read-only (see GITLAB_SCOPE), so a write needs their own `glab` login.
 */
export async function glPost(repo: Pick<GitLabRepo, 'host'>, endpoint: string, body: unknown): Promise<any> {
  const glab = resolveBinary('glab')
  if (!glab) throw new Error(`This needs the \`glab\` command, signed in to ${repo.host} (run \`glab auth login --hostname ${repo.host}\`), but \`glab\` was not found.`)
  return new Promise((resolve, reject) => {
    const child = execFile(glab, ['api', '--hostname', repo.host, '--method', 'POST', '--header', 'Content-Type: application/json', '--input', '-', endpoint], { timeout: 30000, maxBuffer: 16 * 1024 * 1024, env: { ...buildEnv('agent'), NO_PROMPT: '1' } }, (err, stdout, stderr) => {
      if (err) {
        const msg = `${stderr}\n${stdout}`.trim() || err.message
        return reject(new Error(/401|unauthorized|auth login|not logged in|no token/i.test(msg) ? `You are not signed in to \`glab\` for ${repo.host} (run \`glab auth login --hostname ${repo.host}\`).` : msg))
      }
      try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Unexpected response from GitLab')) }
    })
    child.stdin?.on('error', () => { /* the process failed early; the callback reports why */ })
    child.stdin?.end(JSON.stringify(body))
  })
}

/**
 * GET from a GitLab API as text, with the user's sign-in when there is one (refreshed once if GitLab turns it down), else
 * anonymously. Unlike glGet it returns any answer, errors included, and does not parse it: for a CI job's log.
 */
export async function glGetRaw(repo: Pick<GitLabRepo, 'base'>, endpoint: string): Promise<{ status: number; type: string; text: string; auth: boolean }> {
  const accept = 'application/json, text/plain;q=0.9'
  let token = await gitlabToken(repo.base).catch(() => undefined)
  let res = await apiFetch(repo, endpoint, token, accept)
  if (token && res.status === 401) {
    token = await gitlabTokenRejected(repo.base, token).catch(() => undefined)
    res = await apiFetch(repo, endpoint, token, accept)
  }
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text(), auth: !!token }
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
  const via: Via = { auth: false }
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
    // With no local checkout to say which commit matters (e.g. the upstream repo), judge the default branch's head.
    const sha = latestSha ?? (async () => {
      const info = await glGet(ciRepo, projectApi(ciRepo), {}, via)
      if (typeof info?.default_branch !== 'string') throw new Error('Unexpected response from GitLab')
      const head = await glGet(ciRepo, `${projectApi(ciRepo)}/repository/commits/${enc(info.default_branch)}`, {}, via)
      if (typeof head?.id !== 'string') throw new Error('Unexpected response from GitLab')
      return head.id as string
    })()
    jobs.push(Promise.resolve(sha).then((s) => getCommitCi(ciUrl, s)).then((v) => void (stats.ciLatest = v), (e) => void (stats.errors.ciLatest = String(e?.message ?? e))))
  }
  await Promise.all(jobs)
  if (jobs.length) {
    stats.authenticated = via.auth
    if (!via.auth) {
      if (via.why) stats.anonymousReason = via.why
      // A private project cannot be seen at all without signing in, so offer it (CI first: that is the one polled most).
      stats.signInHost = (ciRepo ?? issuesRepo)!.base
    }
  }
  return stats
}

/** The most recent pipelines of `ciUrl`'s project, newest first. */
export async function listCiRuns(ciUrl: string, page: number): Promise<CiRunList> {
  const repo = parseGitLabRepo(ciUrl)
  if (!repo) throw new Error('Not a GitLab repository')
  const via: Via = { auth: false }
  const body = await glGet(repo, `${projectApi(repo)}/pipelines`, { per_page: String(CI_PAGE_SIZE), page: String(page) }, via)
  return {
    project: repo.path,
    runs: mapCiRuns(pipelines(body)),
    // The total is in a response header, which the CLI does not show; a full page may be followed by another.
    hasMore: body.length >= CI_PAGE_SIZE,
    authenticated: via.auth,
    ...(via.auth ? {} : { signInHost: repo.base }),
  }
}

const SHA = /^[0-9a-f]{7,64}$/i
const checkShas = (shas: unknown): string[] => {
  if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !SHA.test(s))) throw new Error('Invalid commit')
  return shas as string[]
}

/** GitLab's pipeline filter wants the full commit id; abbreviations are expanded first. */
async function fullSha(repo: GitLabRepo, sha: string, via: Via): Promise<string> {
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
  const via: Via = { auth: false }
  const full = await fullSha(repo, sha, via).catch((e) => {
    // A commit the project does not have (yet) has no pipelines.
    if (e?.status === 404) return undefined
    throw e
  })
  if (!full) return { state: 'none', runs: 0, authenticated: via.auth }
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
  return { ...classifyCommitRuns(runs, branchRuns, movedOn), authenticated: via.auth }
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
  const via: Via = { auth: false }
  const info = await glGet(repo, projectApi(repo), {}, via)
  if (typeof info?.default_branch !== 'string') throw new Error('Unexpected response from GitLab')
  const head = await glGet(repo, `${projectApi(repo)}/repository/commits/${enc(info.default_branch)}`, {}, via)
  if (typeof head?.id !== 'string') throw new Error('Unexpected response from GitLab')
  const ci = await getCommitCi(ciUrl, head.id)
  if (ci.state !== 'passed') return { ci, contained: [], authenticated: via.auth }
  const contained: string[] = []
  for (const sha of new Set(list)) {
    // The head includes `sha` exactly when their merge base is `sha` itself. An unknown commit is not included.
    const base = await glGet(repo, `${projectApi(repo)}/repository/merge_base`, [['refs[]', sha], ['refs[]', head.id]], via).catch(() => undefined)
    if (typeof base?.id === 'string' && base.id.toLowerCase().startsWith(sha.toLowerCase())) contained.push(sha)
  }
  return { ci, contained, authenticated: via.auth }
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
