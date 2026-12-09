/**
 * Lets the agent read from the user's GitLab through Tuska's own sign-in, without ever holding the token.
 *
 * The agent calls the `gitlab_get` tool of the app's local MCP server (approvals.ts); the app adds the token, refreshes it
 * when it runs out, and returns the answer. The token never enters the agent's environment, so nothing the agent runs
 * (project scripts, text in a CI log that tries to steer it) can take it away. What can be asked for is deliberately
 * narrow: GET only, only the task's own project (its `origin` and `upstream` remotes), and only the parts of it a person
 * debugging would look at: not CI variables, tokens, webhooks or runners.
 */
import fs from 'node:fs'
import path from 'node:path'
import { features, parseRemote, type Remote } from './detect'
import { glGetRaw } from './gitlab'

export const GITLAB_TOOL_NAME = 'gitlab_get'
const MAX_CHARS = 60_000

/** The first part of a project's API that may be read. Everything else (settings, members, hooks, ...) is not offered. */
const READABLE = new Set([
  'issues', 'issues_statistics', 'merge_requests', 'pipelines', 'jobs', 'commits', 'repository', 'labels', 'milestones', 'releases',
])
/** Parts that would hand over secrets even when nested under a readable part (e.g. `pipelines/1/variables`). */
const SECRET_PARTS = new Set(['variables', 'secure_files', 'access_tokens', 'deploy_tokens', 'deploy_keys', 'hooks', 'runners', 'integrations', 'services'])

/**
 * The URL of each remote in a checkout's git config, read from the file rather than by running `git`: this runs in the app's
 * main process every time a prompt is sent, where waiting for a child process (slow on Windows) would freeze the window.
 */
export function remoteUrls(cwd: string): Record<string, string> {
  try {
    let gitDir = path.join(cwd, '.git')
    if (fs.statSync(gitDir).isFile()) { // a linked worktree: ".git" names the real folder, which names the shared one
      gitDir = path.resolve(cwd, /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'))?.[1].trim() ?? '')
      try { gitDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()) } catch { /* not linked */ }
    }
    const urls: Record<string, string> = {}
    let remote: string | undefined
    for (const line of fs.readFileSync(path.join(gitDir, 'config'), 'utf8').split(/\r?\n/)) {
      const section = /^\s*\[(.+)\]\s*$/.exec(line)
      if (section) remote = /^remote\s+"(.+)"$/.exec(section[1])?.[1]
      else if (remote) {
        const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1]
        if (url && !(remote in urls)) urls[remote] = url
      }
    }
    return urls
  } catch { return {} }
}

/** The GitLab projects a checkout belongs to: its `origin` and `upstream` remotes, when they are not on GitHub. */
export function gitlabReposOf(cwd: string): Remote[] {
  if (!features.gitlab) return []
  const urls = remoteUrls(cwd)
  const repos: Remote[] = []
  for (const name of ['origin', 'upstream']) {
    const r = parseRemote(urls[name])
    if (r && r.host !== 'github.com' && !repos.some((x) => x.base === r.base && x.path === r.path)) repos.push(r)
  }
  return repos
}

/** What the agent is told about the tool, when it has it. */
export function gitlabNote(repos: Remote[]): string {
  if (!repos.length) return ''
  const names = repos.map((r) => `${r.base}/${r.path}`).join(' and ')
  return `You can read from GitLab (${names}) with the ${GITLAB_TOOL_NAME} tool, which uses the user's own sign-in in Tuska; neither \`glab\` nor a token is needed, and you should not ask for either. Pass the API path after /api/v4/ with the project path URL-encoded as one segment, e.g. \`projects/${encodeURIComponent(repos[0].path)}/jobs/123/trace\` for a CI job's log or \`projects/${encodeURIComponent(repos[0].path)}/pipelines?ref=main&per_page=5\`. It is read-only and limited to this project's issues, merge requests, pipelines, jobs, commits and repository.`
}

export type Checked = { ok: true; repo: Remote; endpoint: string; tail: boolean } | { ok: false; error: string }

/** Decides whether `input` (an API path with optional query) may be fetched, and rebuilds it in canonical form. */
export function checkGitLabPath(repos: Remote[], input: unknown): Checked {
  const no = (error: string): Checked => ({ ok: false, error })
  if (typeof input !== 'string') return no('path must be a string')
  let s = input.trim().replace(/^\/+/, '').replace(/^api\/v4\//, '')
  if (!s || s.length > 2000 || /[\u0000-\u001f\u007f\\#\s]/.test(s)) return no('That is not a valid GitLab API path')
  const q = s.indexOf('?')
  const pathPart = q < 0 ? s : s.slice(0, q)
  const query = q < 0 ? '' : s.slice(q + 1)
  const segments = pathPart.split('/')
  if (segments[0] !== 'projects' || segments.length < 3) return no(`Only paths of the form projects/<URL-encoded project path>/<issues|merge_requests|pipelines|jobs|commits|repository|…> can be read`)
  let decoded: string[]
  try { decoded = segments.map((x) => decodeURIComponent(x)) } catch { return no('That is not a valid GitLab API path') }
  const repo = repos.find((r) => r.path.toLowerCase() === decoded[1].toLowerCase())
  if (!repo) return no(`Only this task's own project can be read: ${repos.map((r) => r.path).join(', ')}`)
  const rest = decoded.slice(2)
  if (!READABLE.has(rest[0])) return no(`${rest[0]} cannot be read; the readable parts are: ${[...READABLE].join(', ')}`)
  // Only `repository/files/<encoded path>` legitimately holds an encoded slash; anywhere else it could smuggle in a second path.
  const slashOk = rest[0] === 'repository' && rest[1] === 'files'
  if (rest.some((x) => (x.includes('/') && !slashOk) || x.split('/').some((part) => part === '.' || part === '..') || SECRET_PARTS.has(x.toLowerCase()))) return no('That part of the project cannot be read')
  const params = new URLSearchParams(query)
  const qs = params.toString()
  const endpoint = `projects/${encodeURIComponent(repo.path)}/${rest.map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`
  return { ok: true, repo, endpoint, tail: rest[rest.length - 1] === 'trace' }
}

/** Fetches what the agent asked for. Resolves to the text to give back, and whether it is an error. */
export async function agentGitLabGet(repos: Remote[], input: unknown): Promise<{ text: string; isError: boolean }> {
  const c = checkGitLabPath(repos, input)
  if (!c.ok) return { text: c.error, isError: true }
  try {
    const r = await glGetRaw(c.repo, c.endpoint)
    if (r.status < 200 || r.status >= 300) {
      let msg = `GitLab returned ${r.status}`
      try { const m = JSON.parse(r.text); msg = String(m.message ?? m.error ?? msg) } catch { /* not JSON */ }
      return { text: r.auth ? msg : `${msg} (the user is not signed in to ${c.repo.base}; they can sign in from the project's status line in Tuska)`, isError: true }
    }
    if (!/^(text\/|application\/(json|xml))|\+json/.test(r.type)) return { text: `That is not text (${r.type || 'unknown type'}), so it is not returned`, isError: true }
    const t = r.text
    if (t.length <= MAX_CHARS) return { text: t, isError: false }
    return c.tail
      ? { text: `[the first ${t.length - MAX_CHARS} characters of ${t.length} are left out; this is the end of the log]\n${t.slice(-MAX_CHARS)}`, isError: false }
      : { text: `${t.slice(0, MAX_CHARS)}\n[… ${t.length - MAX_CHARS} more characters left out; narrow the request, e.g. with per_page]`, isError: false }
  } catch (e: any) {
    return { text: `Could not reach GitLab: ${String(e?.message ?? e)}`, isError: true }
  }
}
