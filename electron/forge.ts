/**
 * Project status (open issues, CI) across Git hosts. Each host (GitHub, GitLab) implements `Forge`; the functions
 * exported here find the host a URL belongs to (see detect.ts) and hand the work to it, so callers (the IPC handlers,
 * the dev backend) never need to know which hosts exist. To add a host, implement `Forge` and list it in `forges`.
 */
import { detectForge, features, type ForgeId } from './detect'
import * as github from './github'
import * as gitlab from './gitlab'
import type { CiRunList, CommitCi, CommitPr, DefaultBranchCi, RepoStats } from './github'
import { parseGitLabRepo } from './gitlab'

export interface Forge {
  id: ForgeId
  name: string
  /** The page listing a project's CI runs. */
  ciLink(url: string, repoName: string): string | undefined
  /** The page listing a project's open issues. */
  issuesLink(url: string, repoName: string): string | undefined
  getRepoStats(issuesUrl: string | undefined, ciUrl: string | undefined, latestSha?: string): Promise<RepoStats>
  listCiRuns(ciUrl: string, page: number): Promise<CiRunList>
  getCommitCi(ciUrl: string | undefined, sha: unknown): Promise<CommitCi>
  getCommitsCi(ciUrl: string | undefined, shas: unknown): Promise<Record<string, CommitCi>>
  getDefaultBranchCi(ciUrl: string | undefined, shas: unknown): Promise<DefaultBranchCi | undefined>
  getCommitsPrs(prUrl: string | undefined, shas: unknown): Promise<Record<string, CommitPr | null>>
}

export const forges: Record<ForgeId, Forge> = {
  github: {
    id: 'github',
    name: 'GitHub',
    ciLink: (_url, repo) => `https://github.com/${repo}/actions`,
    issuesLink: (_url, repo) => `https://github.com/${repo}/issues`,
    ...github,
  },
  gitlab: {
    id: 'gitlab',
    name: 'GitLab',
    ciLink: (url) => {
      const r = parseGitLabRepo(url)
      return r && `${r.base}/${r.path}/-/pipelines`
    },
    issuesLink: (url) => {
      const r = parseGitLabRepo(url)
      return r && `${r.base}/${r.path}/-/issues?state=opened`
    },
    ...gitlab,
  },
}

/** The host a repository URL belongs to, or undefined (a local path, or a host that is neither GitHub nor GitLab). */
export async function forgeFor(url: string | undefined): Promise<Forge | undefined> {
  const id = await detectForge(url)
  return id && forges[id]
}

const SHA = /^[0-9a-f]{7,64}$/i
const checkSha = (sha: unknown) => { if (typeof sha !== 'string' || !SHA.test(sha)) throw new Error('Invalid commit') }
const checkShas = (shas: unknown) => { if (!Array.isArray(shas) || shas.length > 200 || shas.some((s) => typeof s !== 'string' || !SHA.test(s))) throw new Error('Invalid commit') }

/** Merges the figures two hosts gave for one project (issues may live upstream on one host while CI runs on a fork elsewhere). */
function mergeStats(parts: RepoStats[]): RepoStats {
  const out: RepoStats = { errors: {} }
  for (const p of parts) {
    for (const k of ['issues', 'ciQueued', 'ciRunning', 'ciLive', 'issuesRepo', 'ciRepo', 'ciLatest', 'ciLink', 'issuesLink'] as const) if (p[k] !== undefined) (out as any)[k] = p[k]
    Object.assign(out.errors, p.errors)
    if (p.ciStale) out.ciStale = [...(out.ciStale ?? []), ...p.ciStale]
  }
  const known = parts.filter((p) => p.authenticated !== undefined)
  if (known.length) {
    out.authenticated = known.every((p) => p.authenticated)
    out.anonymousReason = known.find((p) => !p.authenticated)?.anonymousReason
    const signInHost = known.find((p) => !p.authenticated && p.signInHost)?.signInHost
    if (signInHost) out.signInHost = signInHost
  }
  out.forge = [...new Set(parts.map((p) => p.forge).filter(Boolean))].join(' + ') || undefined
  return out
}

/**
 * Counts open issues in `issuesUrl`'s project and queued/running CI runs in `ciUrl`'s project. They are separate because
 * for a fork, issues usually live upstream while CI runs on the fork. `unsupported` is set when neither is on a known host.
 */
export async function getRepoStats(issuesUrl: string | undefined, ciUrl: string | undefined, latestSha?: string): Promise<RepoStats & { unsupported?: boolean }> {
  const [issuesForge, ciForge] = await Promise.all([forgeFor(issuesUrl), forgeFor(ciUrl)])
  if (!issuesForge && !ciForge) return { errors: {}, unsupported: true }
  const parts: Promise<RepoStats>[] = []
  const tag = (f: Forge, p: Promise<RepoStats>, ci: boolean, url: string | undefined, issues: boolean, iUrl: string | undefined) =>
    p.then((s) => ({
      ...s,
      forge: f.name,
      ...(ci && s.ciRepo && url ? { ciLink: f.ciLink(url, s.ciRepo) } : {}),
      ...(issues && s.issuesRepo && iUrl ? { issuesLink: f.issuesLink(iUrl, s.issuesRepo) } : {}),
    }))
  if (issuesForge && issuesForge === ciForge) parts.push(tag(issuesForge, issuesForge.getRepoStats(issuesUrl, ciUrl, latestSha), true, ciUrl, true, issuesUrl))
  else {
    if (issuesForge) parts.push(tag(issuesForge, issuesForge.getRepoStats(issuesUrl, undefined), false, undefined, true, issuesUrl))
    if (ciForge) parts.push(tag(ciForge, ciForge.getRepoStats(undefined, ciUrl, latestSha), true, ciUrl, false, undefined))
  }
  return mergeStats(await Promise.all(parts))
}

/** Validates a request from the renderer (untrusted input) and lists a project's recent CI runs. */
export async function listCiRuns(req: unknown): Promise<CiRunList> {
  const q = (req ?? {}) as Record<string, unknown>
  if (typeof q.ciUrl !== 'string' || !q.ciUrl.trim()) throw new Error('No repository URL')
  const page = q.page === undefined ? 1 : q.page
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100) throw new Error('Bad page number')
  const ciUrl = q.ciUrl.trim()
  const f = await forgeFor(ciUrl)
  if (!f) throw new Error('Listing CI runs is not supported for this repository yet (only GitHub' + (features.gitlab ? ' and GitLab' : '') + ' for now).')
  return { ...(await f.listCiRuns(ciUrl, page)), forge: f.name }
}

/** CI's verdict on one commit in `ciUrl`'s project. Where there is no known host there is no CI we can see ('none'). */
export async function getCommitCi(ciUrl: string | undefined, sha: unknown): Promise<CommitCi> {
  checkSha(sha)
  const f = await forgeFor(ciUrl)
  return f ? f.getCommitCi(ciUrl, sha) : { state: 'none', runs: 0 }
}

export async function getCommitsCi(ciUrl: string | undefined, shas: unknown): Promise<Record<string, CommitCi>> {
  checkShas(shas)
  const f = await forgeFor(ciUrl)
  if (f) return f.getCommitsCi(ciUrl, shas)
  return Object.fromEntries([...new Set(shas as string[])].map((s) => [s, { state: 'none', runs: 0 } as CommitCi]))
}

export async function getDefaultBranchCi(ciUrl: string | undefined, shas: unknown): Promise<DefaultBranchCi | undefined> {
  checkShas(shas)
  const f = await forgeFor(ciUrl)
  return f?.getDefaultBranchCi(ciUrl, shas)
}

/** The pull request each commit is part of in `prUrl`'s project (null for none). A repository on no known host has none we can see. */
export async function getCommitsPrs(prUrl: string | undefined, shas: unknown): Promise<Record<string, CommitPr | null>> {
  checkShas(shas)
  const f = await forgeFor(prUrl)
  if (f) return f.getCommitsPrs(prUrl, shas)
  return Object.fromEntries([...new Set(shas as string[])].map((s) => [s, null]))
}
