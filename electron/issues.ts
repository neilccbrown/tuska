/**
 * Issue trackers: the list of tickets a user can pick from when starting a "fix ticket" task.
 *
 * Each tracker (GitHub today; GitLab, Jira, ... later) is one `IssueTracker` in `trackers`. To add one,
 * implement the interface and append it there; nothing else (the platform bridge, the dev backend, the UI) needs to
 * know which trackers exist. The UI only ever sees the tracker-neutral `Issue` shape below.
 */
import { ghGet, parseGitHubRepo } from './github'

export interface Issue {
  /** Stable id within its tracker (GitHub: the issue number). */
  id: string
  /** What people call it: "#123" on GitHub, "PROJ-45" on Jira. */
  key: string
  title: string
  url: string
  state: 'open' | 'closed'
  labels: { name: string; color?: string }[]
  author?: string
  /** ISO timestamp of the last activity. */
  updatedAt: string
  comments?: number
}

export type IssueState = 'open' | 'closed' | 'all'

export interface IssueQuery {
  /** The project's repository URL (upstream if there is one; that is where issues usually live). */
  repoUrl: string
  search?: string
  state?: IssueState
  /** 1-based. */
  page?: number
}

export interface IssueList {
  /** Which tracker answered, e.g. "github". */
  tracker: string
  trackerName: string
  /** Display name of the tracked project, e.g. "owner/repo". */
  project: string
  issues: Issue[]
  hasMore: boolean
  /** True if fetched with the user's own login (see ghGet); false if anonymously. */
  authenticated?: boolean
}

export interface IssueTracker {
  id: string
  name: string
  /** True if this tracker can serve issues for the repository URL. */
  supports(repoUrl: string): boolean
  list(query: { repoUrl: string; state: IssueState; page: number; search: string }): Promise<IssueList>
}

export const PAGE_SIZE = 30

/** Builds the GitHub search expression for a query. Search is limited to issues (not pull requests) of one repo. */
export function githubSearchQuery(owner: string, repo: string, state: IssueState, search: string): string {
  const parts = [`repo:${owner}/${repo}`, 'is:issue']
  if (state !== 'all') parts.push(`is:${state}`)
  // Qualifiers typed by the user (repo:other/thing, is:pr) must not widen the search beyond this repo's issues.
  const text = search.replace(/\b(repo|org|user|is|type|in):\S*/gi, ' ').replace(/\s+/g, ' ').trim()
  if (text) parts.push(text)
  return parts.join(' ')
}

/** Converts GitHub's search response into tracker-neutral issues. Skips malformed entries. */
export function mapGitHubIssues(body: any): Issue[] {
  if (!Array.isArray(body?.items)) throw new Error('Unexpected response from GitHub')
  const out: Issue[] = []
  for (const i of body.items) {
    if (!i || typeof i.number !== 'number' || typeof i.title !== 'string' || typeof i.html_url !== 'string') continue
    out.push({
      id: String(i.number),
      key: `#${i.number}`,
      title: i.title,
      url: i.html_url,
      state: i.state === 'closed' ? 'closed' : 'open',
      labels: (Array.isArray(i.labels) ? i.labels : [])
        .filter((l: any) => l && typeof l.name === 'string')
        .map((l: any) => ({ name: l.name, color: typeof l.color === 'string' ? l.color : undefined })),
      author: typeof i.user?.login === 'string' ? i.user.login : undefined,
      updatedAt: String(i.updated_at ?? ''),
      comments: typeof i.comments === 'number' ? i.comments : undefined,
    })
  }
  return out
}

export const githubTracker: IssueTracker = {
  id: 'github',
  name: 'GitHub',
  supports: (url) => !!parseGitHubRepo(url),
  async list({ repoUrl, state, page, search }) {
    const r = parseGitHubRepo(repoUrl)
    if (!r) throw new Error('Not a GitHub repository')
    const via = { gh: false }
    const body = await ghGet(
      'search/issues',
      { q: githubSearchQuery(r.owner, r.repo, state, search), sort: 'updated', order: 'desc', per_page: String(PAGE_SIZE), page: String(page) },
      via,
    )
    return {
      tracker: 'github',
      trackerName: 'GitHub',
      project: `${r.owner}/${r.repo}`,
      issues: mapGitHubIssues(body),
      hasMore: typeof body.total_count === 'number' && page * PAGE_SIZE < body.total_count,
      authenticated: via.gh,
    }
  },
}

/** All known trackers; the first that supports a URL serves it. */
export const trackers: IssueTracker[] = [githubTracker]

/** Validates a request from the renderer (untrusted input) and lists issues from the matching tracker. */
export async function listIssues(req: unknown, available: IssueTracker[] = trackers): Promise<IssueList> {
  const q = (req ?? {}) as Record<string, unknown>
  if (typeof q.repoUrl !== 'string' || !q.repoUrl.trim()) throw new Error('No repository URL')
  const state = q.state === undefined ? 'open' : q.state
  if (state !== 'open' && state !== 'closed' && state !== 'all') throw new Error('Bad issue state')
  const page = q.page === undefined ? 1 : q.page
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100) throw new Error('Bad page number')
  if (q.search !== undefined && typeof q.search !== 'string') throw new Error('Bad search text')
  const search = ((q.search as string | undefined) ?? '').slice(0, 256)
  const repoUrl = q.repoUrl.trim()
  const tracker = available.find((t) => t.supports(repoUrl))
  if (!tracker) throw new Error('Browsing issues is not supported for this repository yet (only GitHub for now).')
  return tracker.list({ repoUrl, state, page, search })
}
