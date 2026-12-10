/**
 * Pull requests (GitHub) and merge requests (GitLab): the list a user can pick from when starting a "review a pull
 * request" task, and the draft review the agent's comments are filed as. The UI sees only the forge-neutral shapes below,
 * so another forge can be added beside the two `forges`.
 */
import { detectForge, features, parseRemote, type Remote } from './detect'
import { ghGet, ghPost, parseGitHubRepo } from './github'
import { glGet, glPost, parseGitLabRepo, type Via } from './gitlab'
import { PAGE_SIZE, type IssueState } from './issues'

export type PullForge = 'github' | 'gitlab'

export interface PullRequest {
  /** The pull request number, as a string. */
  id: string
  /** "#123" on GitHub, "!123" on GitLab. */
  key: string
  forge: PullForge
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
  /** When fetched anonymously from a GitLab: its address (`https://host`), to sign in to from inside the app. */
  signInHost?: string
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
      forge: 'github',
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

/** Converts GitLab's merge requests response into pull requests. Skips malformed entries. */
export function mapGitLabMergeRequests(body: any, viewer?: string): PullRequest[] {
  if (!Array.isArray(body)) throw new Error('Unexpected response from GitLab')
  const me = viewer?.toLowerCase()
  const out: PullRequest[] = []
  for (const i of body) {
    if (!i || typeof i.iid !== 'number' || typeof i.title !== 'string' || typeof i.web_url !== 'string' || !/^https:\/\//.test(i.web_url)) continue
    const assignees: string[] = (Array.isArray(i.assignees) ? i.assignees : []).map((a: any) => a?.username).filter((l: unknown): l is string => typeof l === 'string')
    out.push({
      id: String(i.iid),
      key: `!${i.iid}`,
      forge: 'gitlab',
      title: i.title,
      url: i.web_url,
      state: i.state === 'merged' ? 'merged' : i.state === 'opened' ? 'open' : 'closed',
      draft: i.draft === true || i.work_in_progress === true,
      author: typeof i.author?.username === 'string' ? i.author.username : undefined,
      assignees,
      assignedToMe: !!me && assignees.some((a) => a.toLowerCase() === me),
      updatedAt: String(i.updated_at ?? ''),
      comments: typeof i.user_notes_count === 'number' ? i.user_notes_count : undefined,
      // `with_labels_details` gives objects with a colour ("#428bca"); plain label lists are bare names.
      labels: (Array.isArray(i.labels) ? i.labels : [])
        .map((l: any) => (typeof l === 'string' ? { name: l } : l))
        .filter((l: any) => l && typeof l.name === 'string')
        .map((l: any) => ({ name: l.name, color: typeof l.color === 'string' && /^#[0-9a-f]{6}$/i.test(l.color) ? l.color.slice(1) : undefined })),
    })
  }
  return out
}

interface ListQuery { repoUrl: string; state: IssueState; page: number; search: string }

async function listGitHub(r: { owner: string; repo: string }, { state, page, search }: ListQuery): Promise<PullRequestList> {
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

async function listGitLab(r: Remote, { state, page, search }: ListQuery): Promise<PullRequestList> {
  const via: Via = { auth: false }
  const query: Record<string, string> = {
    // GitLab keeps merged and closed apart: "closed" lists only the ones closed without merging; "all" has both.
    state: state === 'open' ? 'opened' : state,
    order_by: 'updated_at', sort: 'desc',
    with_labels_details: 'true',
    per_page: String(PAGE_SIZE), page: String(page),
  }
  if (search.trim()) query.search = search.trim()
  const [body, viewer] = await Promise.all([
    glGet(r, `projects/${encodeURIComponent(r.path)}/merge_requests`, query, via),
    gitlabViewer(r),
  ])
  return {
    forge: 'gitlab',
    forgeName: 'GitLab',
    project: r.path,
    pulls: mapGitLabMergeRequests(body, viewer),
    // The total is in a response header, which the CLI does not show; a full page may be followed by another.
    hasMore: Array.isArray(body) && body.length >= PAGE_SIZE,
    ...(viewer ? { viewer } : {}),
    authenticated: via.auth,
    ...(via.auth ? {} : { signInHost: r.base }),
  }
}

/** The signed-in GitLab user's username, or undefined when not signed in (or the lookup fails). */
async function gitlabViewer(r: Remote): Promise<string | undefined> {
  const via: Via = { auth: false }
  try {
    const body = await glGet(r, 'user', {}, via)
    return via.auth && typeof body?.username === 'string' ? body.username : undefined
  } catch { return undefined }
}

/** Validates a request from the renderer (untrusted input) and lists the repository's pull (or merge) requests. */
export async function listPullRequests(req: unknown): Promise<PullRequestList> {
  const q = (req ?? {}) as Record<string, unknown>
  if (typeof q.repoUrl !== 'string' || !q.repoUrl.trim()) throw new Error('No repository URL')
  const state = q.state === undefined ? 'open' : q.state
  if (state !== 'open' && state !== 'closed' && state !== 'all') throw new Error('Bad pull request state')
  const page = q.page === undefined ? 1 : q.page
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100) throw new Error('Bad page number')
  if (q.search !== undefined && typeof q.search !== 'string') throw new Error('Bad search text')
  const search = ((q.search as string | undefined) ?? '').slice(0, 256)
  const repoUrl = q.repoUrl.trim()
  const query: ListQuery = { repoUrl, state, page, search }
  const forge = await detectForge(repoUrl)
  if (forge === 'github') return listGitHub(parseGitHubRepo(repoUrl)!, query)
  const gl = forge === 'gitlab' ? parseGitLabRepo(repoUrl) : undefined
  if (gl) return listGitLab(gl, query)
  throw new Error('Reviewing pull requests is only supported for GitHub' + (features.gitlab ? ' and GitLab' : '') + ' repositories for now.')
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

/** What a diff line is paired with on the other side: its number there for an unchanged line, undefined for an added or removed one. */
export interface DiffMap { left: Map<number, number | undefined>; right: Map<number, number | undefined> }

/** The lines of one file's diff that a comment can be attached to, on each side. Context lines are on both, paired. */
export function diffMap(patch: string): DiffMap {
  const left = new Map<number, number | undefined>()
  const right = new Map<number, number | undefined>()
  let a = 0
  let b = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (h) { a = Number(h[1]); b = Number(h[2]); inHunk = true; continue }
    if (!inHunk || line.startsWith('\\')) continue
    if (line.startsWith('+')) right.set(b++, undefined)
    else if (line.startsWith('-')) left.set(a++, undefined)
    else { left.set(a, b); right.set(b, a); a++; b++ }
  }
  return { left, right }
}

/** Just which lines of each side can be commented on. */
export function diffLines(patch: string): { left: Set<number>; right: Set<number> } {
  const { left, right } = diffMap(patch)
  return { left: new Set(left.keys()), right: new Set(right.keys()) }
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
export function placeComments(comments: ReviewComment[], files: Map<string, { left: { has(n: number): boolean }; right: { has(n: number): boolean } }>): { placed: ReviewComment[]; unplaced: ReviewComment[] } {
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

/** Splits a GitLab merge request's web address into its project and number; undefined for anything else. */
export function parseMergeRequestUrl(url: unknown): { remote: Remote; number: number; url: string } | undefined {
  if (typeof url !== 'string') return undefined
  const m = /^(https?:\/\/[^/]+\/.+?)\/-\/merge_requests\/(\d{1,9})(?:[/?#].*)?$/i.exec(url.trim())
  const remote = m && parseRemote(m[1])
  return m && remote ? { remote, number: Number(m[2]), url: `${remote.base}/${remote.path}/-/merge_requests/${m[2]}` } : undefined
}

async function githubDiff(r: { owner: string; repo: string; number: number }): Promise<Map<string, { left: Set<number>; right: Set<number> }>> {
  const out = new Map<string, { left: Set<number>; right: Set<number> }>()
  for (let page = 1; page <= 30; page++) {
    const files = await ghGet(`repos/${r.owner}/${r.repo}/pulls/${r.number}/files`, { per_page: '100', page: String(page) })
    if (!Array.isArray(files)) throw new Error('Unexpected response from GitHub')
    for (const f of files) if (typeof f?.filename === 'string' && typeof f.patch === 'string') out.set(f.filename, diffLines(f.patch))
    if (files.length < 100) break
  }
  return out
}

async function fileGitHub(pr: { owner: string; repo: string; number: number; url: string }, summary: string, comments: ReviewComment[]): Promise<DraftReviewResult> {
  const { placed, unplaced } = placeComments(comments, await githubDiff(pr))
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

interface GitLabFile { oldPath: string; map: DiffMap }

/** The changed files of a merge request with their diffs, by new path. Falls back to the older `changes` endpoint. */
async function gitlabDiff(r: Remote, api: string): Promise<Map<string, GitLabFile>> {
  const out = new Map<string, GitLabFile>()
  const add = (files: unknown) => {
    if (!Array.isArray(files)) throw new Error('Unexpected response from GitLab')
    for (const f of files) if (typeof f?.new_path === 'string' && typeof f.diff === 'string') out.set(f.new_path, { oldPath: typeof f.old_path === 'string' ? f.old_path : f.new_path, map: diffMap(f.diff) })
  }
  try {
    for (let page = 1; page <= 30; page++) {
      const files = await glGet(r, `${api}/diffs`, { per_page: '100', page: String(page) })
      add(files)
      if (files.length < 100) break
    }
  } catch (e) {
    out.clear()
    try { add((await glGet(r, `${api}/changes`))?.changes) } catch { throw e }
  }
  return out
}

/** Where a GitLab draft note goes: an added line has only a new line number, a removed one only an old one, an unchanged one both. */
export function gitlabPosition(c: ReviewComment, file: GitLabFile, refs: { base_sha: string; start_sha: string; head_sha: string }) {
  const onLeft = c.side === 'LEFT'
  const other = (onLeft ? file.map.left : file.map.right).get(c.line)
  const oldLine = onLeft ? c.line : other
  const newLine = onLeft ? other : c.line
  return { position_type: 'text', ...refs, old_path: file.oldPath, new_path: c.path, ...(oldLine !== undefined ? { old_line: oldLine } : {}), ...(newLine !== undefined ? { new_line: newLine } : {}) }
}

/**
 * Files each comment as a GitLab *draft note*: visible only to its author until they publish the review. A comment GitLab
 * refuses (after the first has gone through) joins the overall note instead. Needs the user's own `glab` login.
 */
async function fileGitLab(mr: { remote: Remote; number: number; url: string }, summary: string, comments: ReviewComment[]): Promise<DraftReviewResult> {
  const r = mr.remote
  const api = `projects/${encodeURIComponent(r.path)}/merge_requests/${mr.number}`
  const [files, versions] = await Promise.all([gitlabDiff(r, api), glGet(r, `${api}/versions`)])
  const v = Array.isArray(versions) ? versions[0] : undefined
  if (typeof v?.base_commit_sha !== 'string' || typeof v.start_commit_sha !== 'string' || typeof v.head_commit_sha !== 'string') throw new Error('Unexpected response from GitLab')
  const refs = { base_sha: v.base_commit_sha, start_sha: v.start_commit_sha, head_sha: v.head_commit_sha }
  const { placed, unplaced } = placeComments(comments, new Map([...files].map(([path, f]) => [path, { left: f.map.left, right: f.map.right }])))
  const filed: ReviewComment[] = []
  const refused = [...unplaced]
  let firstError: unknown
  for (const c of placed) {
    try {
      await glPost(r, `${api}/draft_notes`, { note: c.body, position: gitlabPosition(c, files.get(c.path)!, refs) })
      filed.push(c)
    } catch (e) {
      firstError ??= e
      // Nothing has gone through yet: this is a problem with the whole request (not signed in, no access), so say so.
      if (c === placed[0]) throw e
      refused.push(c)
    }
  }
  const body = reviewBody(summary, refused)
  if (body) {
    try { await glPost(r, `${api}/draft_notes`, { note: body }) } catch (e: any) {
      if (filed.length) throw new Error(`${filed.length} draft comments were created, but the overall comment could not be: ${String(e?.message ?? e)}`)
      throw e
    }
  }
  return { pageUrl: `${mr.url}/diffs`, placed: filed.length, unplaced: refused.length }
}

/**
 * Files the comments as a *draft* review on the pull (or merge) request: only its author sees it, and can read, edit and
 * delete each comment on the "Files changed" page before submitting (or discarding) it. Nothing is visible to anyone else.
 */
export async function createDraftReview(req: unknown): Promise<DraftReviewResult> {
  const q = (req ?? {}) as Record<string, unknown>
  const gh = parsePullUrl(q.url)
  const gl = gh ? undefined : parseMergeRequestUrl(q.url)
  if (!gh && !gl) throw new Error('Not a GitHub pull request or GitLab merge request address')
  if (q.summary !== undefined && typeof q.summary !== 'string') throw new Error('Bad summary')
  const summary = ((q.summary as string | undefined) ?? '').slice(0, 20_000)
  const comments = validateReviewComments(q.comments ?? [])
  if (!comments.length && !summary.trim()) throw new Error('Nothing to file')
  if (gh) return fileGitHub(gh, summary, comments)
  if ((await detectForge(`${gl!.remote.base}/${gl!.remote.path}`)) !== 'gitlab') throw new Error('Not a GitLab merge request address')
  return fileGitLab(gl!, summary, comments)
}
