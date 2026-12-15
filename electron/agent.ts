import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { safeRm, safeRmAsync } from './safeRm'
import { assertGitSafe } from './gitGuard'
import path from 'node:path'
import { MODEL_VALUE } from './modelValue'
import { HARNESSES, type AgentModel, isHarnessId, type AgentEvent, type HarnessId } from './agentEvents'
import type { ApprovalBroker } from './approvals'
import { ClaudeBackend } from './backends/claude'
import { CodexBackend } from './backends/codex'
import { CopilotBackend } from './backends/copilot'
import { PiBackend } from './backends/pi'
import type { AgentBackend, BackendRun, SendRequest } from './backends/types'
import { inlineImageType } from './attachments'
import { buildEnv } from './env'
import { ATTACHMENT_DIR, resolveInCheckout } from './files'
import { isAllowedGitUrl } from './gitUrl'
import { cacheLargeFiles, git as planetGit, configureSatelliteRemotes, createSatellite, ensurePlanet, fetchFromPlanet, UPSTREAM, planetHealthy, repointSatellite, rootCommits, listPlanetFiles, planetOf, refreshPlanetIfStale, searchPlanetContent, readPlanetFile, type ContentSearchResult, type FileRead, isInsidePlanets, planetPath, repoNameFromUrl } from './planet'
import { detectProject, repoFilesFromGit, type ProjectDetection } from './setup'
import { inferWorkflow } from './workflow'

export type Emit = (taskId: string, event: AgentEvent) => void

export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export { detachFromPlanet, repairSatellite, repoNameFromUrl } from './planet'

/** Clones in progress, so one can be cancelled. */
const cloning = new Map<string, AbortController>()

/** Stops a task's clone, if one is running; its half-made folder is deleted and the clone rejects. */
export function cancelClone(taskId: string): void {
  cloning.get(String(taskId))?.abort()
}

/** The project's upstream URL, validated: '' for none, undefined if the caller does not know it. */
function checkedUpstream(upstreamUrl: unknown): string | undefined {
  if (upstreamUrl === undefined || upstreamUrl === null) return undefined
  if (typeof upstreamUrl !== 'string') throw new Error('Invalid upstream URL')
  if (upstreamUrl.trim() && !isAllowedGitUrl(upstreamUrl.trim())) throw new Error('Invalid upstream URL: use an https://, ssh:// or git@host:path address')
  return upstreamUrl.trim()
}

/**
 * Creates a task's checkout (a "satellite") at <root>/<repo>/<taskId> and returns its path. It borrows its history from
 * the project's shared "planet" (created on first use, refreshed on later ones); see planet.ts.
 * onProgress receives each progress line git prints (e.g. "Receiving objects:  45% (450/1000)").
 */
export async function cloneRepo(
  root: string,
  taskId: string,
  gitUrl: string,
  onProgress: (line: string) => void = () => {},
  upstreamUrl?: string,
  skipLargeFiles = false,
): Promise<string> {
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  const upstream = checkedUpstream(upstreamUrl)

  const dest = path.join(root, repoNameFromUrl(gitUrl), taskId)
  if (fs.existsSync(dest)) throw new Error(`Checkout already exists: ${dest}`)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const ctl = new AbortController()
  cloning.set(taskId, ctl)
  try {
    const planet = await ensurePlanet(root, gitUrl, onProgress, ctl.signal, upstream)
    await createSatellite(planet, dest, gitUrl, onProgress, ctl.signal, upstream, skipLargeFiles)
    return dest
  } catch (e) {
    safeRm(dest)
    throw e
  } finally {
    if (cloning.get(taskId) === ctl) cloning.delete(taskId)
  }
}

/**
 * Brings an unused, pre-made checkout (see the new-task pool) up to date: refreshes the project's planet, fetches the
 * real remote and fast-forwards the checked-out branch. `changed` says whether the commit moved, so the caller knows to
 * reinstall dependencies. Being offline is not an error: the checkout stays as it was.
 */
export async function updateCheckout(root: string, cwd: unknown, gitUrl: string, upstreamUrl?: string): Promise<{ changed: boolean }> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  const upstream = checkedUpstream(upstreamUrl)
  const dir = validateCheckout(root, cwd)
  const run = (args: string[]) => planetGit(dir, args, 120_000)
  const head = () => run(['rev-parse', 'HEAD']).then((s) => s.trim()).catch(() => '')
  const before = await head()
  try {
    const planet = await ensurePlanet(root, gitUrl, () => {}, undefined, upstream)
    await cacheLargeFiles(planet)
    await fetchFromPlanet(dir)
    await run(['fetch', '--prune', 'origin'])
    await run(['merge', '--ff-only', '@{u}'])
  } catch { /* offline, or no upstream branch: use the checkout as it is */ }
  return { changed: (await head()) !== before }
}

/**
 * The new-project wizard's first step: makes (or refreshes) the project's planet, the shared history, and reads it
 * directly, with no checkout, to detect a web project. The planet stays, so the first task is quick; `planetCreated`
 * says whether this call made it, which is what lets a cancelled wizard remove it again.
 */
export async function probeRepo(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}): Promise<ProjectDetection & { planetCreated: boolean }> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  const planetCreated = !fs.existsSync(planetPath(root, gitUrl))
  const planet = await ensurePlanet(root, gitUrl, onProgress)
  return { ...detectProject(await repoFilesFromGit(planet)), workflow: await inferWorkflow(planet), planetCreated }
}

/**
 * Deletes a project's planet, for a wizard that was cancelled after making it. Refuses (returns false) if any
 * checkout of a repository with that name exists, since satellites borrow their history from the planet.
 */
export function discardPlanet(root: string, gitUrl: string): boolean {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  const checkouts = path.join(root, repoNameFromUrl(gitUrl))
  if (fs.existsSync(checkouts) && fs.readdirSync(checkouts).length) return false
  const planet = planetPath(root, gitUrl)
  if (!isInsidePlanets(root, planet)) return false
  if (dependentsOfPlanet(root, planet).length) return false // a checkout somewhere still borrows from it
  safeRm(planet)
  return true
}

export type ChangeOriginResult = { ok: true; updated: number } | { ok: false; reason: 'unrelated' | 'unverifiable' }

/**
 * Switches a project from one origin URL to another, if the new repository is the same project: it must share a root
 * commit with the old one (a different URL for the same repository, or a fork or move of it). Then every existing
 * checkout is re-pointed at the new URL and keeps borrowing from the old planet as well, so nothing is lost. If the
 * histories are unrelated (or the old one cannot be read, so cannot be compared) nothing changes, and a planet this
 * call made for the new URL is removed again. Rejects, changing nothing, if the new URL cannot be fetched.
 */
export async function changeOrigin(root: string, oldUrl: string, newUrl: string, onProgress: (line: string) => void = () => {}): Promise<ChangeOriginResult> {
  if (!isAllowedGitUrl(oldUrl) || !isAllowedGitUrl(newUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  const oldDir = planetPath(root, oldUrl)
  const newDir = planetPath(root, newUrl)
  const samePlanet = path.resolve(oldDir) === path.resolve(newDir)
  const created = !fs.existsSync(newDir)
  await ensurePlanet(root, newUrl, onProgress)
  if (!samePlanet) {
    if (!(await planetHealthy(oldDir))) await ensurePlanet(root, oldUrl, onProgress).catch(() => undefined)
    const verdict = await (async (): Promise<'ok' | 'unrelated' | 'unverifiable'> => {
      if (!(await planetHealthy(oldDir))) return 'unverifiable'
      const before = await rootCommits(oldDir)
      if (!before.size) return 'ok' // nothing in the old repository to lose
      const after = await rootCommits(newDir)
      return [...before].some((c) => after.has(c)) ? 'ok' : 'unrelated'
    })()
    if (verdict !== 'ok') {
      if (created) discardPlanet(root, newUrl)
      return { ok: false, reason: verdict }
    }
  }
  let updated = 0
  for (const cwd of dependentsOfPlanet(root, oldDir)) {
    if (await repointSatellite(cwd, oldUrl, newUrl, newDir)) updated++
  }
  return { ok: true, updated }
}

/** The files in the project's planet repository, after updating it from the remote. */
export async function listProjectFiles(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}): Promise<string[]> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL: use an https://, ssh:// or git@host:path address')
  return listPlanetFiles(root, gitUrl, onProgress)
}

/** Searches the file contents in a project's planet (as left by listProjectFiles) for literal text. */
export async function searchProjectContent(root: string, gitUrl: string, query: string, matchCase: boolean): Promise<ContentSearchResult> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  return searchPlanetContent(root, gitUrl, query, matchCase)
}

/** One file as committed in a project's planet (read-only). */
export async function readProjectFile(root: string, gitUrl: string, file: string): Promise<FileRead> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  return readPlanetFile(root, gitUrl, file)
}

export { resolveBinary } from './bin'

export { agentEnv, checkClaude, parseAuthStatus, permissionMode, projectConfigArgs, resolveClaude, sandboxArgs, sessionExists, signInClaude, type ClaudeCheck } from './backends/claude'
export type { SendRequest } from './backends/types'


export { MODEL_VALUE }
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

/** Resolves `cwd` and checks it is an existing directory inside our checkouts folder. */
export function validateCheckout(checkoutsRoot: string, cwd: unknown): string {
  const root = path.resolve(checkoutsRoot) + path.sep
  const resolved = path.resolve(String(cwd))
  // The planets (shared history) are an implementation detail: never a place an agent may run or the UI may inspect.
  if (!resolved.startsWith(root) || isInsidePlanets(checkoutsRoot, resolved) || !fs.existsSync(resolved)) throw new Error('Checkout not found')
  return resolved
}

export interface RepoState {
  /** Modified, staged or untracked files. */
  uncommitted: number
  /** Commits on any local branch that exist on no remote. */
  unpushed: number
  stashes: number
  /** Lines added / removed as a pull request against the upstream default branch would show them: working copy vs the merge-base (HEAD if there is no upstream, or if the committed work is already merged there). Untracked files only count once `git add`ed. */
  added: number
  removed: number
  /** The commit currently checked out (absent in a repository with no commits). */
  head?: string
  /** True when everything committed here is already in the target branch (merged there, or squash/rebase-merged). Absent when there is no target branch or no commit. */
  merged?: boolean
}

export const git = (cwd: string, args: string[], maxBuffer?: number): Promise<string> =>
  new Promise((resolve, reject) => {
    try { assertGitSafe(args) } catch (e) { return reject(e) }
    execFile('git', args, { cwd, timeout: 20000, ...(maxBuffer ? { maxBuffer } : {}), env: { ...buildEnv('git'), GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout))
  })

/**
 * Every push recorded in the reflogs of the checkout's remote-tracking branches. Git logs each as "update by push"
 * however it was made (`git push`, `gh pr create`, a script...), so fetching and pulling, which also move these
 * branches, are not mistaken for one. null if it can't be read.
 */
export async function pushSnapshot(cwd: string): Promise<string[] | null> {
  try {
    const log = await git(cwd, ['log', '-g', '--date=unix', '--format=%gD %H', '--grep-reflog=^update by push$', '--glob=refs/remotes/*', '--'])
    return log.split('\n').filter(Boolean)
  } catch {
    return null
  }
}

/** A branch name the user may configure as the diff target: plain ref characters only, never something git could read as an option. */
const SAFE_REF = /^[\w][\w./-]{0,199}$/

/**
 * The branch a pull request would be measured against: the `preferred` one if it exists in this checkout, else the
 * upstream default branch (origin/HEAD, then origin/main, origin/master), else undefined.
 */
export async function findBaseBranch(cwd: string, preferred?: unknown): Promise<string | undefined> {
  const tryGit = (args: string[]) => git(cwd, args).then((o) => o.trim(), () => '')
  const head = await tryGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const wanted = typeof preferred === 'string' && SAFE_REF.test(preferred.trim()) ? [preferred.trim()] : []
  for (const c of [...wanted, head, 'origin/main', 'origin/master'].filter(Boolean)) {
    if (await tryGit(['rev-parse', '--verify', '--quiet', `${c}^{commit}`])) return c
  }
  return undefined
}

/** Sums `git diff --numstat` output (binary files show "-" and count as 0). */
export function sumNumstat(out: string): { added: number; removed: number } {
  let added = 0, removed = 0
  for (const l of out.split('\n')) {
    const [a, r] = l.split('\t')
    added += Number(a) || 0
    removed += Number(r) || 0
  }
  return { added, removed }
}

const lines = (s: string) => s.split('\n').filter((l) => l.trim()).length

/** The planet's own ref for `<remote>/<branch>` (origin's branches are its heads, upstream's are under refs/remotes/upstream), as a commit id. */
async function planetTip(planet: string, ref: string): Promise<string | undefined> {
  const m = /^(origin|upstream)\/(.+)$/.exec(ref)
  if (!m || !SAFE_REF.test(m[2])) return undefined
  const full = m[1] === 'origin' ? `refs/heads/${m[2]}` : `refs/remotes/${UPSTREAM}/${m[2]}`
  const sha = (await git(planet, ['rev-parse', '--verify', '--quiet', `${full}^{commit}`]).catch(() => '')).trim()
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : undefined
}

/**
 * The branch tip to measure against. A checkout's own `origin/<branch>` and `upstream/<branch>` are only as fresh as
 * its last fetch, which nothing does regularly, whereas the project's planet (refreshed in the background, and the only
 * thing that polls origin and upstream) has the newest tip: the satellite can read it, because it borrows the planet's
 * objects. So when `wanted` (the target branch setting) is a branch of origin or upstream that the planet knows, its
 * tip is used if the checkout lacks that branch or has an older copy. Anything else, or any error, gives `found`
 * (the checkout's own best choice) unchanged.
 */
async function withPlanetTip(cwd: string, found: string | undefined, wanted: string | undefined, root?: string): Promise<string | undefined> {
  const planet = root ? planetOf(cwd) : undefined
  if (!planet || !isInsidePlanets(root!, planet)) return found
  try {
    if (wanted && wanted !== found) {
      const sha = await planetTip(planet, wanted)
      if (sha) return sha // the checkout has no such branch (e.g. it never fetched upstream)
    }
    if (!found) return found
    const sha = await planetTip(planet, found)
    if (!sha) return found
    await git(cwd, ['merge-base', '--is-ancestor', found, sha]) // rejects unless the planet is at or ahead of our copy
    return sha
  } catch {
    return found
  }
}

/**
 * True if everything committed in this checkout is already in `base` although the commits themselves are not (the
 * work was squash- or rebase-merged): merging HEAD into base changes nothing. False if unsure (conflicts, old git).
 */
async function committedWorkIsInBase(cwd: string, base: string): Promise<boolean> {
  try {
    const merged = (await git(cwd, ['merge-tree', '--write-tree', 'HEAD', base])).split('\n')[0].trim()
    const tree = (await git(cwd, ['rev-parse', `${base}^{tree}`])).trim()
    return merged !== '' && merged === tree
  } catch {
    return false
  }
}

/**
 * Work that exists only in this checkout. "Unpushed" is judged against the remote refs as last fetched. The +/- counts
 * are measured against the newest known tip of the target branch (see withPlanetTip) and ignore committed work that
 * has already been merged there. `root` (the checkouts folder) enables the planet lookup.
 */
/** What the +/- counts are measured against: the merge base with the target branch (see getRepoState), or undefined when there is none (then HEAD is used). */
async function diffBase(cwd: string, targetBranch?: unknown, root?: string): Promise<{ head: string; mergeBase: string; merged: boolean | undefined }> {
  const found = await findBaseBranch(cwd, targetBranch)
  const wanted = typeof targetBranch === 'string' && SAFE_REF.test(targetBranch.trim()) ? targetBranch.trim() : undefined
  const base = await withPlanetTip(cwd, found, wanted, root)
  const head = (await git(cwd, ['rev-parse', 'HEAD']).catch(() => '')).trim()
  let mergeBase = base ? (await git(cwd, ['merge-base', 'HEAD', base]).catch(() => '')).trim() : ''
  // The base has moved on and our commits are not part of it: they may still be in it, merged under other hashes.
  if (base && head && mergeBase && mergeBase !== head && await committedWorkIsInBase(cwd, base)) mergeBase = head
  return { head, mergeBase, merged: base && head && mergeBase ? mergeBase === head : undefined }
}

export interface RepoDiffFile {
  path: string
  /** The previous path, for a rename. */
  from?: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  /** The text before and after (empty on the missing side). Both empty when `skipped`. */
  before: string
  after: string
  /** Why the text is not shown: a binary file, or one too big. */
  skipped?: 'binary' | 'large'
}

const DIFF_FILE_LIMIT = 2 * 1024 * 1024

/**
 * The files behind getRepoState's +/- counts, with the text on each side: the working tree against the same base
 * (`git diff <merge base>`: committed and uncommitted changes to tracked files, so new files only appear once git-added).
 */
export async function getRepoDiff(cwd: string, targetBranch?: unknown, root?: string): Promise<RepoDiffFile[]> {
  const { mergeBase } = await diffBase(cwd, targetBranch, root)
  const ref = mergeBase || 'HEAD'
  const tokens = (await git(cwd, ['diff', ref, '--name-status', '-z'], 16 * 1024 * 1024)).split('\0')
  const entries: { status: string; path: string; from?: string }[] = []
  for (let i = 0; i < tokens.length && tokens[i];) {
    const code = tokens[i][0]
    if (code === 'R' || code === 'C') { entries.push({ status: code, from: tokens[i + 1], path: tokens[i + 2] }); i += 3 } else { entries.push({ status: code, path: tokens[i + 1] }); i += 2 }
  }
  const read = async (read: () => Promise<string>): Promise<string | 'binary' | 'large'> => {
    try {
      const text = await read()
      return text.includes('\0') ? 'binary' : text
    } catch (e) {
      return /maxBuffer/i.test((e as Error).message) ? 'large' : ''
    }
  }
  return Promise.all(entries.map(async (e): Promise<RepoDiffFile> => {
    const status = e.status === 'A' ? 'added' : e.status === 'D' ? 'deleted' : e.status === 'R' ? 'renamed' : 'modified'
    const [before, after] = await Promise.all([
      status === 'added' ? '' : read(() => git(cwd, ['show', `${ref}:${e.from ?? e.path}`], DIFF_FILE_LIMIT)),
      status === 'deleted' ? '' : read(async () => {
        const f = path.join(cwd, e.path)
        if (fs.statSync(f).size > DIFF_FILE_LIMIT) throw new Error('maxBuffer')
        return fs.readFileSync(f, 'utf8')
      }),
    ])
    const skipped = [before, after].find((x) => x === 'binary' || x === 'large') as 'binary' | 'large' | undefined
    return { path: e.path, ...(e.from ? { from: e.from } : {}), status, before: skipped ? '' : before as string, after: skipped ? '' : after as string, ...(skipped ? { skipped } : {}) }
  }))
}

export async function getRepoState(cwd: string, targetBranch?: unknown, root?: string, fetchFromPlanetFirst = false): Promise<RepoState> {
  if (fetchFromPlanetFirst) await fetchFromPlanet(cwd)
  const { head, mergeBase, merged } = await diffBase(cwd, targetBranch, root)
  const [status, unpushed, stash, numstat] = await Promise.all([
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['rev-list', '--count', '--branches', '--not', '--remotes']),
    git(cwd, ['stash', 'list']),
    git(cwd, ['diff', mergeBase || 'HEAD', '--numstat']).catch(() => ''),
  ])
  return { uncommitted: lines(status), unpushed: Number(unpushed.trim()) || 0, stashes: lines(stash), ...sumNumstat(numstat), head: head || undefined, ...(merged !== undefined ? { merged } : {}) }
}

/** Updates a project's planet from its remote unless that happened within the last `minutes`. Resolves true if it did. */
export async function refreshProjectPlanet(root: string, gitUrl: string, minutes: unknown, upstreamUrl?: unknown): Promise<boolean> {
  if (!isAllowedGitUrl(gitUrl)) throw new Error('Invalid Git URL')
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 525600) throw new Error('Invalid interval')
  const upstream = checkedUpstream(upstreamUrl)
  const refreshed = await refreshPlanetIfStale(root, gitUrl, minutes * 60_000, upstream)
  if (refreshed) await syncSatellites(root, gitUrl, upstream)
  return refreshed
}

/**
 * Gives every existing checkout of the project the remotes it should have (see planet.ts) and lets it see what the
 * planet has just fetched. This is how checkouts made before upstream was supported, and ones whose project's upstream
 * has since changed, catch up. One broken checkout does not stop the others.
 */
async function syncSatellites(root: string, gitUrl: string, upstreamUrl?: string) {
  const planet = planetPath(root, gitUrl)
  for (const cwd of dependentsOfPlanet(root, planet)) {
    try {
      if ((await git(cwd, ['config', '--get', 'remote.origin.url']).catch(() => '')).trim() !== gitUrl) continue // another project's checkout
      await configureSatelliteRemotes(cwd, planet, gitUrl, upstreamUrl)
      await fetchFromPlanet(cwd)
    } catch { /* leave this one as it was */ }
  }
}

/**
 * Deletes a task's working copy. The shared planet it borrows from is left alone. Refuses if the copy holds work that
 * exists nowhere else (uncommitted changes, unpushed commits, stashes) or if that cannot be determined, unless `force`
 * (the user was warned and chose to delete anyway, or the copy is a brand-new clone that was cancelled).
 */
export async function removeCheckout(checkoutsRoot: string, cwd: unknown, force = false): Promise<void> {
  const dir = validateCheckout(checkoutsRoot, cwd)
  if (!force && fs.existsSync(path.join(dir, '.git'))) {
    let state: RepoState
    try {
      state = await getRepoState(dir, undefined, checkoutsRoot)
    } catch (e: any) {
      throw new Error(`Not deleting ${dir}: could not check it for unsaved work (${e?.message ?? e})`)
    }
    if (state.uncommitted || state.unpushed || state.stashes) {
      throw new Error(`Not deleting ${dir}: it has work that exists nowhere else (${state.uncommitted} uncommitted, ${state.unpushed} unpushed, ${state.stashes} stashed)`)
    }
  }
  await safeRmAsync(dir)
}

/** Checkouts (of any repository) that borrow history from `planet`, found by reading their alternates files. */
function dependentsOfPlanet(root: string, planet: string): string[] {
  const found: string[] = []
  const wanted = path.join(path.resolve(planet), 'objects')
  for (const repo of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const repoDir = path.join(root, repo)
    if (isInsidePlanets(root, repoDir) || !fs.statSync(repoDir).isDirectory()) continue
    for (const task of fs.readdirSync(repoDir)) {
      try {
        const alt = fs.readFileSync(path.join(repoDir, task, '.git', 'objects', 'info', 'alternates'), 'utf8')
        if (alt.split('\n').some((l) => path.resolve(l.trim()) === wanted)) found.push(path.join(repoDir, task))
      } catch { /* not a satellite, or no alternates */ }
    }
  }
  return found
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Validates an untrusted send request: the agent may only run inside a checkout we created. */
export function validateSend(checkoutsRoot: string, req: Record<string, unknown>): { taskId: string; req: SendRequest } {
  const taskId = String(req.taskId)
  if (!SAFE_ID.test(taskId)) throw new Error('Invalid task id')
  const cwd = validateCheckout(checkoutsRoot, req.cwd)
  if (!UUID.test(String(req.sessionId))) throw new Error('Invalid session id')
  const rules = Array.isArray(req.allowRules) ? req.allowRules : []
  if (rules.length > 500 || rules.some((r) => typeof r !== 'string' || r.length > 10000)) throw new Error('Invalid allow rules')
  let devPort: number | undefined
  if (req.devPort !== undefined && req.devPort !== null) {
    if (!Number.isInteger(req.devPort) || (req.devPort as number) < 1024 || (req.devPort as number) > 65535) throw new Error('Invalid dev port')
    devPort = req.devPort as number
  }
  let verification: string | false | undefined
  if (req.verification !== undefined && req.verification !== null) {
    if (req.verification !== false && (typeof req.verification !== 'string' || req.verification.length > 20000)) throw new Error('Invalid verification setting')
    verification = req.verification
  }
  let extraInstructions: string | undefined
  if (req.extraInstructions !== undefined && req.extraInstructions !== null) {
    if (typeof req.extraInstructions !== 'string' || req.extraInstructions.length > 20000) throw new Error('Invalid extra instructions')
    extraInstructions = req.extraInstructions.trim() || undefined
  }
  let model: string | undefined
  if (req.model !== undefined && req.model !== null && req.model !== '') {
    if (typeof req.model !== 'string' || !MODEL_VALUE.test(req.model)) throw new Error('Invalid model')
    model = req.model
  }
  if (req.harness !== undefined && req.harness !== null && !isHarnessId(req.harness)) throw new Error('Invalid coding agent')
  const harness = isHarnessId(req.harness) ? req.harness : undefined
  let effort: string | undefined
  if (req.effort !== undefined && req.effort !== null && req.effort !== '') {
    // Claude's levels are fixed; other agents name their own, which only need to be a plain word.
    const known = (e: string) => (!harness || harness === 'claude' ? EFFORT_LEVELS.includes(e) : /^[a-z]{1,16}$/.test(e))
    if (typeof req.effort !== 'string' || !known(req.effort)) throw new Error('Invalid effort level')
    effort = req.effort
  }
  const images = harnessImages(cwd, req.images, harness)
  return { taskId, req: { harness, cwd, sessionId: String(req.sessionId), resume: !!req.resume, prompt: String(req.prompt), allowRules: rules as string[], devPort, ...(req.named === true ? { named: true } : {}), extraInstructions, ...(verification !== undefined ? { verification } : {}), model, effort, ...(req.readOnly === true ? { readOnly: true } : {}), ...(images.length ? { images } : {}) } }
}

/** Reads the attached images named in a send request (checkout-relative paths inside the attachment folder). Nothing for a harness that cannot take them inline. */
function harnessImages(cwd: string, paths: unknown, harness: HarnessId | undefined): NonNullable<SendRequest['images']> {
  if (paths === undefined || paths === null) return []
  if (!Array.isArray(paths) || paths.length > 20) throw new Error('Invalid images')
  if (!HARNESSES[harness ?? 'claude'].capabilities.images) return []
  return paths.map((p) => {
    if (typeof p !== 'string' || !p.startsWith(`${ATTACHMENT_DIR}/`)) throw new Error('Invalid image path')
    const real = resolveInCheckout(cwd, p)
    const mediaType = inlineImageType(real, fs.statSync(real).size)
    if (!mediaType) throw new Error('That image cannot be sent inline')
    return { mediaType, data: fs.readFileSync(real).toString('base64'), path: real, name: path.basename(real) }
  })
}

/**
 * Runs one prompt at a time per task through a backend (the coding harness), and does what is common to all of them:
 * remembers what is running, tells a deliberate stop from a crash, and notices when a run pushed to the remote.
 */
export class AgentRunner {
  private running = new Map<string, BackendRun>()
  /** Runs the user cut short with Interrupt, so their end is reported as deliberate rather than as a crash. */
  private interrupted = new Set<string>()
  /** Runs that have given their result, though their process may still be finishing up (e.g. writing a prompt suggestion). */
  private answered = new Set<string>()
  /** `broker` enables interactive approval of actions the agent isn't automatically allowed to take. */
  constructor(private emit: Emit, private broker?: ApprovalBroker, private opts: { portGuardPath?: string; backends?: Partial<Record<HarnessId, AgentBackend>> } = {}) {}

  private backends: Partial<Record<HarnessId, AgentBackend>> = {}

  /** The latest run started for each task, to tell whether a run's exit is being reported after a newer run began. */
  private runNumbers = new Map<string, number>()

  /** The backend for a harness, made on first use (so the Copilot SDK is only loaded by someone who uses it). */
  backend(harness: HarnessId = 'claude'): AgentBackend {
    return this.backends[harness] ??= this.opts.backends?.[harness] ?? (harness === 'copilot' ? new CopilotBackend() : harness === 'codex' ? new CodexBackend() : harness === 'pi' ? new PiBackend() : new ClaudeBackend())
  }

  /** What every installed harness (or just `only`) says about the account's usage right now, read without spending tokens. Never throws. */
  async probeUsage(only?: HarnessId): Promise<AgentEvent[]> {
    const all = await Promise.all((only ? [only] : (['claude', 'codex', 'copilot'] as const)).map((h) => this.backend(h).probeUsage?.().catch(() => []) ?? []))
    return all.flat()
  }

  /** The models a harness offers; none where it cannot say. Never throws. */
  async listModels(harness: HarnessId): Promise<AgentModel[]> {
    return (await this.backend(harness).listModels?.().catch(() => [])) ?? []
  }

  send(taskId: string, req: SendRequest): void {
    const previous = this.running.get(taskId)
    if (previous && !this.answered.has(taskId)) throw new Error('The agent is still working on the previous prompt')
    previous?.interrupt() // it has answered, so the new prompt need not wait for it
    this.answered.delete(taskId)

    const pushesBefore = pushSnapshot(req.cwd)
    const runNo = (this.runNumbers.get(taskId) ?? 0) + 1
    this.runNumbers.set(taskId, runNo)
    // Once a newer run has started, nothing more from this one may be taken to be about the task.
    const superseded = () => this.runNumbers.get(taskId) !== runNo
    const run = this.backend(req.harness).start(req, {
      taskId,
      broker: this.broker,
      portGuardPath: this.opts.portGuardPath,
      emit: (ev) => {
        if (superseded()) return
        if (ev.type === 'result') this.answered.add(taskId)
        // Background work finishing can wake the agent after a result: it is working again.
        else if (ev.type === 'text' || ev.type === 'thinking' || ev.type === 'tool_start') this.answered.delete(taskId)
        this.emit(taskId, ev)
      },
      exit: async (code, stderr) => {
        const replaced = superseded()
        if (!replaced) this.running.delete(taskId)
        const deliberate = !replaced && this.interrupted.delete(taskId)
        const exit: AgentEvent = { type: 'process_exit', code, stderr, ...(deliberate ? { interrupted: true } : {}) }
        // A deliberate stop reports its exit straight away: the run is already over (the CLI may even have reported a
        // result), so the user can send the next prompt, and a slow remote check must not let this exit land on that new run.
        if (deliberate) this.emit(taskId, exit)
        // If the run pushed, say so: CI is probably about to start.
        const [before, after] = await Promise.all([pushesBefore, pushSnapshot(req.cwd)])
        // The check can be slow, so the user may already have sent another prompt: say so, so that the
        // late news about the old push is not taken to be about the new run.
        if (before && after?.some((push) => !before.includes(push))) this.emit(taskId, { type: 'remote_updated', ...(superseded() ? { superseded: true } : {}) })
        if (!deliberate && !superseded()) this.emit(taskId, exit)
      },
    })
    this.running.set(taskId, run)
  }

  /** Passes a message to the run in progress without stopping it. False if there is none that can take it. */
  async steer(taskId: string, req: SendRequest): Promise<boolean> {
    const run = this.running.get(taskId)
    if (!run?.steer || this.answered.has(taskId) || this.interrupted.has(taskId)) return false
    return run.steer(req.prompt, req.images)
  }

  /** Stops the task's agent mid-run (the session stays on disk, so the next prompt continues it). False if nothing was running. */
  interrupt(taskId: string): boolean {
    const run = this.running.get(taskId)
    if (!run) return false
    this.interrupted.add(taskId)
    run.interrupt()
    return true
  }

  /** Ids of the tasks whose agent process is running now. */
  runningIds(): string[] { return [...this.running.keys()] }

  killAll() {
    for (const r of this.running.values()) r.interrupt()
  }
}
