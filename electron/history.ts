import fs from 'node:fs'
import { isAllowedGitUrl } from './gitUrl'
import { ensurePlanet, git, planetPath } from './planet'

/** Reading commit history, for the History view. Everything here only reads. */

export const HISTORY_LIMIT = 200
export const MAX_COMMIT_FILES = 1000

export interface RefLabel {
  name: string
  kind: 'branch' | 'remote' | 'tag' | 'head'
  /** The branch that is checked out. */
  current?: boolean
}
export interface Commit {
  sha: string
  parents: string[]
  author: string
  /** Commit date, ISO 8601. */
  date: string
  subject: string
  refs: RefLabel[]
  /** On a local branch (or HEAD) but on no remote branch: not pushed. */
  localOnly?: boolean
}
export interface History { commits: Commit[]; /** True if there are older commits than these. */ truncated: boolean }
export interface CommitFile {
  /** git's status letter: A added, M modified, D deleted, R renamed, C copied, T type changed. */
  status: string
  path: string
  /** Where a renamed or copied file came from. */
  from?: string
}
export interface CommitDetail {
  subject: string
  /** The rest of the commit message, after the subject. */
  body: string
  files: CommitFile[]
  /** True if there were more files than are listed. */
  truncated: boolean
}

const MAX_BODY = 20_000

const FIELDS = 6

/** Turns the `%D` decorations (with --decorate=full) into labels, keeping only the refs in `known`. */
function parseRefs(decorations: string, known: Set<string>, showHead: boolean): RefLabel[] {
  const out: RefLabel[] = []
  for (let item of decorations.split(', ')) { // ref names cannot contain spaces
    if (item === 'HEAD') { if (showHead) out.push({ name: 'HEAD', kind: 'head' }); continue }
    const current = showHead && item.startsWith('HEAD -> ')
    item = item.replace(/^HEAD -> /, '').replace(/^tag: /, '')
    if (!known.has(item)) continue
    const m = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(item)
    if (!m) continue
    out.push({ name: m[2], kind: m[1] === 'heads' ? 'branch' : m[1] === 'tags' ? 'tag' : 'remote', ...(current && { current }) })
  }
  return out
}

export function parseLog(out: string, known: Set<string>, showHead: boolean): Commit[] {
  const parts = out.split('\0')
  const commits: Commit[] = []
  for (let i = 0; i + FIELDS <= parts.length; i += FIELDS) {
    const [sha, parents, author, date, decorations, subject] = parts.slice(i, i + FIELDS)
    commits.push({ sha, parents: parents.split(' ').filter(Boolean), author, date, subject, refs: parseRefs(decorations, known, showHead) })
  }
  return commits
}

const lines = (s: string) => s.split('\n').filter(Boolean)

/**
 * The newest commits reachable from `refs` (and HEAD), children always before their parents. The refs are passed on
 * stdin because a repository can have more of them than fit on a command line.
 */
async function log(dir: string, refs: string[], showHead: boolean, limit: number): Promise<History> {
  const head = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false)
  const revs = [...refs, ...(head ? ['HEAD'] : [])]
  if (!revs.length) return { commits: [], truncated: false } // nothing committed yet
  const out = await git(dir, [
    'log', '--date-order', `--max-count=${limit + 1}`, '-z', '--decorate=full', '--no-show-signature', '--no-color',
    '--format=%H%x00%P%x00%an%x00%cI%x00%D%x00%s', '--stdin',
  ], 60000, revs.join('\n') + '\n')
  const commits = parseLog(out, new Set(refs), showHead)
  return { commits: commits.slice(0, limit), truncated: commits.length > limit }
}

async function localRefs(dir: string): Promise<string[]> {
  const out = await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'])
  return lines(out).filter((r) => !/^refs\/remotes\/[^/]+\/HEAD$/.test(r))
}

/** The history of a task's checkout: its own branches (with any unpushed commits), the remote's, and the tags. */
export async function checkoutHistory(cwd: string, limit = HISTORY_LIMIT): Promise<History> {
  const history = await log(cwd, await localRefs(cwd), true, limit)
  if (!history.commits.length) return history
  // Tags are left out: git does not record whether one has been pushed.
  const head = history.commits.some((c) => c.refs.some((r) => r.current || r.kind === 'head'))
  const local = new Set(lines(await git(cwd, ['rev-list', ...(head ? ['HEAD'] : []), '--branches', '--not', '--remotes', '--'], 60000)))
  for (const c of history.commits) if (local.has(c.sha)) c.localOnly = true
  return history
}

/** Updates the project's planet from its remote, then returns the history of the branches and tags the remote has. */
export async function projectHistory(root: string, gitUrl: string, limit = HISTORY_LIMIT): Promise<History> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  const dir = await ensurePlanet(root, gitUrl)
  let refs = await localRefs(dir)
  try {
    // The planet never prunes (satellites may need old objects), so it still has branches since deleted upstream.
    const remote = new Set(lines(await git(dir, ['ls-remote', '--refs', 'origin'])).map((l) => l.split('\t')[1]))
    refs = refs.filter((r) => remote.has(r))
  } catch { /* offline: show everything we have */ }
  return log(dir, refs, false, limit)
}

export function parseNameStatus(out: string): CommitFile[] {
  const parts = out.split('\0')
  const files: CommitFile[] = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].trim()[0]
    if (!status) continue
    if (status === 'R' || status === 'C') files.push({ status, from: parts[++i], path: parts[++i] })
    else files.push({ status, path: parts[++i] })
  }
  return files
}

/** A commit's message and what it changed; for a merge, compared with the branch it was merged into (its first parent). */
export async function commitDetail(dir: string, sha: string): Promise<CommitDetail> {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('Invalid commit')
  const one = ['log', '-1', '--no-show-signature', '--no-color']
  const [message, names] = await Promise.all([
    git(dir, [...one, '--format=%s%x00%b', sha, '--'], 60000),
    git(dir, [...one, '-z', '--format=', '--name-status', '--find-renames', '--root', '--diff-merges=first-parent', sha, '--'], 60000),
  ])
  const [subject, body = ''] = message.split('\0')
  const files = parseNameStatus(names)
  return { subject, body: body.trim().slice(0, MAX_BODY), files: files.slice(0, MAX_COMMIT_FILES), truncated: files.length > MAX_COMMIT_FILES }
}

/** The shared repository holding a commit listed by `projectHistory` (which has already brought it up to date). */
export function projectDir(root: string, gitUrl: string): string {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  const dir = planetPath(root, gitUrl)
  if (!fs.existsSync(dir)) throw new Error('This project has not been fetched yet; open its history first')
  return dir
}
