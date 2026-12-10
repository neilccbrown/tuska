/**
 * Pull requests: the list a user can pick from when starting a "review a pull request" task. GitHub only for now;
 * the UI sees the forge-neutral `PullRequest` shape below, so another forge can be added beside `listPullRequests`.
 */
import { ghGet, ghPost, parseGitHubRepo } from './github'
import { PAGE_SIZE, type IssueState } from './issues'

export interface PullRequest {
  /** The pull request number, as a string. */
  id: string
  /** "#123". */
  key: string
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  author?: string
  /** Logins of the people it is assigned to. */
  assignees: string[]
  /** True if it is assigned to the signed-in user (the UI shows those in bold). */
  assignedToMe: boolean
  /** ISO timestamp of the last activity. */
  updatedAt: string
  comments?: number
  labels: { name: string; color?: string }[]
}

export interface PullRequestList {
  forge: string
  forgeName: string
  /** Display name of the repository, e.g. "owner/repo". */
  project: string
  pulls: PullRequest[]
  hasMore: boolean
  /** The signed-in user's login, when known. */
  viewer?: string
  /** True if fetched with the user's own login; false if anonymously. */
  authenticated?: boolean
  signIn?: string
}

/** Builds the GitHub search expression: pull requests (not issues) of one repo. */
export function githubPullSearchQuery(owner: string, repo: string, state: IssueState, search: string): string {
  const parts = [`repo:${owner}/${repo}`, 'is:pr']
  if (state !== 'all') parts.push(`is:${state}`)
  // Qualifiers typed by the user (repo:other/thing, is:issue) must not widen the search beyond this repo's pull requests.
  const text = search.replace(/\b(repo|org|user|is|type|in):\S*/gi, ' ').replace(/\s+/g, ' ').trim()
  if (text) parts.push(text)
  return parts.join(' ')
}

/** Converts GitHub's search response into pull requests. Skips malformed entries. */
export function mapGitHubPulls(body: any, viewer?: string): PullRequest[] {
  if (!Array.isArray(body?.items)) throw new Error('Unexpected response from GitHub')
  const me = viewer?.toLowerCase()
  const out: PullRequest[] = []
  for (const i of body.items) {
    if (!i || typeof i.number !== 'number' || typeof i.title !== 'string' || typeof i.html_url !== 'string' || !/^https:\/\//.test(i.html_url)) continue
    const assignees: string[] = (Array.isArray(i.assignees) ? i.assignees : []).map((a: any) => a?.login).filter((l: unknown): l is string => typeof l === 'string')
    out.push({
      id: String(i.number),
      key: `#${i.number}`,
      title: i.title,
      url: i.html_url,
      state: i.state !== 'closed' ? 'open' : i.pull_request?.merged_at ? 'merged' : 'closed',
      draft: i.draft === true,
      author: typeof i.user?.login === 'string' ? i.user.login : undefined,
      assignees,
      assignedToMe: !!me && assignees.some((a) => a.toLowerCase() === me),
      updatedAt: String(i.updated_at ?? ''),
      comments: typeof i.comments === 'number' ? i.comments : undefined,
      labels: (Array.isArray(i.labels) ? i.labels : [])
        .filter((l: any) => l && typeof l.name === 'string')
        .map((l: any) => ({ name: l.name, color: typeof l.color === 'string' ? l.color : undefined })),
    })
  }
  return out
}

/** The signed-in GitHub user's login, or undefined when not signed in (or the lookup fails). */
async function viewerLogin(): Promise<string | undefined> {
  const via = { gh: false }
  try {
    const body = await ghGet('user', {}, via)
    return via.gh && typeof body?.login === 'string' ? body.login : undefined
  } catch { return undefined }
}

/** Validates a request from the renderer (untrusted input) and lists the repository's pull requests. */
export async function listPullRequests(req: unknown): Promise<PullRequestList> {
  const q = (req ?? {}) as Record<string, unknown>
  if (typeof q.repoUrl !== 'string' || !q.repoUrl.trim()) throw new Error('No repository URL')
  const state = q.state === undefined ? 'open' : q.state
  if (state !== 'open' && state !== 'closed' && state !== 'all') throw new Error('Bad pull request state')
  const page = q.page === undefined ? 1 : q.page
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100) throw new Error('Bad page number')
  if (q.search !== undefined && typeof q.search !== 'string') throw new Error('Bad search text')
  const search = ((q.search as string | undefined) ?? '').slice(0, 256)
  const r = parseGitHubRepo(q.repoUrl.trim())
  if (!r) throw new Error('Reviewing pull requests is only supported for GitHub repositories for now.')
  const via = { gh: false }
  const [body, viewer] = await Promise.all([
    ghGet(
      'search/issues',
      { q: githubPullSearchQuery(r.owner, r.repo, state, search), sort: 'updated', order: 'desc', per_page: String(PAGE_SIZE), page: String(page) },
      via,
    ),
    viewerLogin(),
  ])
  return {
    forge: 'github',
    forgeName: 'GitHub',
    project: `${r.owner}/${r.repo}`,
    pulls: mapGitHubPulls(body, viewer),
    hasMore: typeof body.total_count === 'number' && page * PAGE_SIZE < body.total_count,
    ...(viewer ? { viewer } : {}),
    authenticated: via.gh,
    signIn: 'gh auth login',
  }
}

// ---- Draft reviews ----

/** One comment the agent proposes, anchored to a line of the pull request's diff. */
export interface ReviewComment {
  path: string
  line: number
  /** RIGHT is the new version of the file (the default), LEFT the old one (for removed lines). */
  side?: 'LEFT' | 'RIGHT'
  body: string
}

export interface DraftReviewResult {
  /** The pull request's "Files changed" page, where the pending review's comments can be read, edited, deleted and submitted. */
  pageUrl: string
  /** Link to the pending review itself, when GitHub gave one. */
  reviewUrl?: string
  /** Comments attached to a line. */
  placed: number
  /** Comments whose line is not in the diff, so they went into the review's text instead. */
  unplaced: number
}

const MAX_COMMENTS = 100
const MAX_BODY = 10_000

/** Splits a pull request's web address into its repository and number; undefined for anything else. */
export function parsePullUrl(url: unknown): { owner: string; repo: string; number: number; url: string } | undefined {
  if (typeof url !== 'string') return undefined
  const m = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/i.exec(url.trim())
  const repo = m && parseGitHubRepo(m[1])
  return m && repo ? { ...repo, number: Number(m[2]), url: `https://github.com/${repo.owner}/${repo.repo}/pull/${m[2]}` } : undefined
}

/** The lines of one file's diff that a review comment can be attached to, on each side. Context lines count for both. */
export function diffLines(patch: string): { left: Set<number>; right: Set<number> } {
  const left = new Set<number>()
  const right = new Set<number>()
  let a = 0
  let b = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (h) { a = Number(h[1]); b = Number(h[2]); inHunk = true; continue }
    if (!inHunk || line.startsWith('\\')) continue
    if (line.startsWith('+')) right.add(b++)
    else if (line.startsWith('-')) left.add(a++)
    else { left.add(a++); right.add(b++) }
  }
  return { left, right }
}

/** Checks the comments sent by the renderer (untrusted input). */
export function validateReviewComments(input: unknown): ReviewComment[] {
  if (!Array.isArray(input)) throw new Error('No comments')
  if (input.length > MAX_COMMENTS) throw new Error(`Too many comments (at most ${MAX_COMMENTS})`)
  return input.map((c: any) => {
    if (!c || typeof c.path !== 'string' || !c.path.trim() || c.path.length > 500) throw new Error('A comment has no file path')
    if (typeof c.line !== 'number' || !Number.isInteger(c.line) || c.line < 1 || c.line > 10_000_000) throw new Error('A comment has a bad line number')
    if (c.side !== undefined && c.side !== 'LEFT' && c.side !== 'RIGHT') throw new Error('A comment has a bad side')
    if (typeof c.body !== 'string' || !c.body.trim()) throw new Error('A comment is empty')
    return { path: c.path.trim(), line: c.line, side: c.side ?? 'RIGHT', body: c.body.slice(0, MAX_BODY) }
  })
}

/** Which comments can be attached to the diff, and which cannot. */
export function placeComments(comments: ReviewComment[], files: Map<string, { left: Set<number>; right: Set<number> }>): { placed: ReviewComment[]; unplaced: ReviewComment[] } {
  const placed: ReviewComment[] = []
  const unplaced: ReviewComment[] = []
  for (const c of comments) ((files.get(c.path)?.[c.side === 'LEFT' ? 'left' : 'right'].has(c.line)) ? placed : unplaced).push(c)
  return { placed, unplaced }
}

/** The text of the review: the summary, then any comments that had no place in the diff. */
export function reviewBody(summary: string, unplaced: ReviewComment[]): string {
  const parts = [summary.trim()]
  if (unplaced.length) parts.push(['Comments that could not be attached to a line of the diff:', ...unplaced.map((c) => `- \`${c.path}:${c.line}\`: ${c.body.trim()}`)].join('\n\n'))
  return parts.filter(Boolean).join('\n\n')
}

async function diffFiles(r: { owner: string; repo: string; number: number }): Promise<Map<string, { left: Set<number>; right: Set<number> }>> {
  const out = new Map<string, { left: Set<number>; right: Set<number> }>()
  for (let page = 1; page <= 30; page++) {
    const files = await ghGet(`repos/${r.owner}/${r.repo}/pulls/${r.number}/files`, { per_page: '100', page: String(page) })
    if (!Array.isArray(files)) throw new Error('Unexpected response from GitHub')
    for (const f of files) if (typeof f?.filename === 'string' && typeof f.patch === 'string') out.set(f.filename, diffLines(f.patch))
    if (files.length < 100) break
  }
  return out
}

/**
 * Files the comments as a *pending* review on the pull request: GitHub shows it only to its author, who can read, edit and
 * delete each comment on the "Files changed" page and then submit it (or discard it). Nothing is visible to anyone else.
 */
export async function createDraftReview(req: unknown): Promise<DraftReviewResult> {
  const q = (req ?? {}) as Record<string, unknown>
  const pr = parsePullUrl(q.url)
  if (!pr) throw new Error('Not a GitHub pull request address')
  if (q.summary !== undefined && typeof q.summary !== 'string') throw new Error('Bad summary')
  const summary = ((q.summary as string | undefined) ?? '').slice(0, 20_000)
  const comments = validateReviewComments(q.comments ?? [])
  if (!comments.length && !summary.trim()) throw new Error('Nothing to file')
  const { placed, unplaced } = placeComments(comments, await diffFiles(pr))
  let res: any
  try {
    // No "event": that is what makes the review pending instead of submitted.
    res = await ghPost(`repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`, {
      body: reviewBody(summary, unplaced),
      comments: placed.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body })),
    })
  } catch (e: any) {
    const msg = String(e?.message ?? e)
    if (/pending review/i.test(msg)) throw new Error('You already have a pending review on this pull request. Submit or discard it on GitHub first, then try again.')
    throw e
  }
  const reviewUrl = typeof res?.html_url === 'string' && res.html_url.startsWith('https://') ? res.html_url : undefined
  return { pageUrl: `${pr.url}/files`, ...(reviewUrl ? { reviewUrl } : {}), placed: placed.length, unplaced: unplaced.length }
}
