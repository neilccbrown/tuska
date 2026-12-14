import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { safeRm, safeRename, safeWrite } from './safeRm'
import { assertGitSafe } from './gitGuard'
import path from 'node:path'
import { buildEnv } from './env'
import { withToolDirs } from './bin'

/**
 * Shared project history: one "planet" per project, one "satellite" per task.
 *
 * The planet is a bare repository, hidden under <checkouts>/_planets, holding a project's full history. Each
 * satellite (a task's working folder) is an ordinary independent repository that borrows the planet's history
 * through git "alternates" (`objects/info/alternates`, just a path), so it costs only its working files. Branches,
 * stashes, config and remotes are all per-satellite. Fetches and pushes from a satellite go straight to the real
 * remote; the planet is only refreshed from the remote, by us: before each new satellite is made, and in the background every few minutes.
 *
 * Remotes. The planet's `origin` is the project's repository and, when the project has one, its `upstream` is the
 * repository that origin was forked from (kept under refs/remotes/upstream/*, so it never mixes with the planet's own
 * branches). The planet is the only thing that polls them in the background (a new satellite also fetches origin once). A satellite has the same two remotes (so an agent can pull
 * from and push to them), plus `planet`, the local bare repository, which it fetches from to learn what
 * upstream looks like (refs/remotes/planet/upstream/*) without touching the network. Its origin/* it keeps by its own
 * fetches (the planet never prunes, so mirroring it would bring back deleted branches); the planet's tips of origin's
 * and upstream's branches can also be read directly, because the satellite borrows the planet's objects.
 * Nothing may be pushed to `planet`.
 *
 * SAFETY: a satellite depends on the planet keeping every object it ever fetched. So the planet is configured never
 * to expire reflogs or prune, never auto-gc, and is fetched WITHOUT --prune (deleting a ref deletes its reflog, which
 * is what keeps rewritten/deleted upstream commits alive). If the planet is lost, recreating it at the same path
 * heals satellites, because objects are content-addressed (see repairSatellite). detachFromPlanet makes a satellite
 * fully independent, e.g. before the planet is deleted.
 */
export const PLANETS_DIR = '_planets'

export function repoNameFromUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? 'repo'
  return last.replace(/\.git$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'repo'
}

/** Where a project's planet lives. Keyed by URL (not just name), so two repos called "app" never collide. */
export function planetPath(root: string, gitUrl: string): string {
  const normalized = gitUrl.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
  const hash = createHash('sha1').update(normalized).digest('hex').slice(0, 10)
  return path.join(root, PLANETS_DIR, `${repoNameFromUrl(gitUrl)}-${hash}.git`)
}

/** True for anything inside the hidden planets folder. */
export function isInsidePlanets(root: string, p: string): boolean {
  const planets = path.join(path.resolve(root), PLANETS_DIR)
  const resolved = path.resolve(p)
  return resolved === planets || resolved.startsWith(planets + path.sep)
}

// git-lfs only reports progress to a terminal unless told otherwise.
const ENV: Record<string, string> = { ...buildEnv('git'), GIT_TERMINAL_PROMPT: '0', GIT_LFS_FORCE_PROGRESS: '1' }
// git runs helpers such as git-lfs from the PATH, which an app opened from the Finder or a launcher hardly has.
if (process.platform !== 'win32') ENV.PATH = withToolDirs(ENV.PATH)

/** Runs git (feeding it `input`, if given) and returns stdout; rejects with git's message. */
export function git(cwd: string, args: string[], timeout = 30000, input?: string): Promise<string> {
  try { assertGitSafe(args) } catch (e) { return Promise.reject(e) }
  return gitUnchecked(cwd, args, timeout, input)
}

/** Like `git`, for the one or two places that must run a destructive command, having already established it is wanted. */
export function gitDestructive(cwd: string, args: string[], timeout = 30000): Promise<string> {
  return gitUnchecked(cwd, args, timeout)
}

function gitUnchecked(cwd: string, args: string[], timeout: number, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, { cwd, timeout, env: ENV, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout))
    if (input !== undefined) {
      child.stdin?.on('error', () => {}) // git may exit before reading it all; the exit status says why
      child.stdin?.end(input)
    }
  })
}

/** Like `git`, but keeps only the first `max` characters of what it prints, however much that is. */
export function gitStart(cwd: string, args: string[], max: number, timeout = 30000): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    try { assertGitSafe(args) } catch (e) { return reject(e) }
    const child = spawn('git', args, { cwd, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    let err = ''
    let truncated = false
    const timer = setTimeout(() => child.kill(), timeout)
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (truncated) return
      text += d
      if (text.length > max) { truncated = true; text = text.slice(0, max); child.kill() }
    })
    child.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-1000) })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (truncated || code === 0) resolve({ text, truncated })
      else reject(new Error(err.trim() || `git ${args[0]} failed`))
    })
  })
}

/** Runs a long git command (clone/fetch), reporting each progress line git prints. Rejects with git's fatal message. */
function gitStreaming(args: string[], cwd: string | undefined, onProgress: (line: string) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    try { assertGitSafe(args) } catch (e) { return reject(e) }
    if (signal?.aborted) return reject(new Error('Cancelled'))
    const child = spawn('git', ['-c', 'protocol.ext.allow=never', ...args], { cwd, env: ENV, stdio: ['ignore', 'ignore', 'pipe'] })
    signal?.addEventListener('abort', () => { child.kill(); reject(new Error('Cancelled')) }, { once: true })
    let pending = ''
    const tail: string[] = []
    const flush = (final: boolean) => {
      // git redraws progress with \r, so both \r and \n end a line.
      const parts = pending.split(/[\r\n]+/)
      pending = final ? '' : (parts.pop() ?? '')
      for (const part of parts) {
        const line = part.trim()
        if (!line) continue
        if (!/\d+%/.test(line)) { tail.push(line); if (tail.length > 12) tail.shift() }
        onProgress(line)
      }
    }
    child.stderr.on('data', (c: Buffer) => { pending += c.toString('utf8'); flush(false) })
    child.on('error', (e) => reject(new Error(e.message)))
    child.on('close', (code) => {
      flush(true)
      if (code === 0) return resolve()
      const fatal = tail.findIndex((l) => l.startsWith('fatal:') || l.startsWith('error:'))
      // git-lfs says why it failed before git's own error lines, so those are kept too.
      const from = tail.some((l) => /git[- ]lfs|smudge filter lfs/i.test(l)) ? 0 : fatal
      reject(new Error(from >= 0 ? tail.slice(from).join('\n') : `git ${args[0]} failed (exit ${code})`))
    })
  })
}

/** Serialises work on one planet: two git processes must not update the same repository at once. */
const locks = new Map<string, Promise<unknown>>()
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn)
  locks.set(key, run)
  void run.finally(() => { if (locks.get(key) === run) locks.delete(key) }).catch(() => {})
  return run
}

/** The settings that stop git from ever discarding history the satellites may still need. */
const PROTECTION: [string, string][] = [
  ['core.logAllRefUpdates', 'always'], // bare repos don't keep reflogs by default; the reflog is what keeps replaced tips alive
  ['gc.auto', '0'],
  ['gc.pruneExpire', 'never'],
  ['gc.reflogExpire', 'never'],
  ['gc.reflogExpireUnreachable', 'never'],
  ['maintenance.auto', 'false'],
  ['receive.autogc', 'false'],
]

async function configurePlanet(dir: string) {
  for (const [k, v] of PROTECTION) await git(dir, ['config', k, v])
  // Mirror the remote's branches and tags into the planet's own refs (a bare clone does not set this up).
  await git(dir, ['config', '--replace-all', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*'])
  await git(dir, ['config', '--add', 'remote.origin.fetch', '+refs/tags/*:refs/tags/*'])
}

/** Where the planet keeps upstream's branches, and the matching remote name. */
export const UPSTREAM = 'upstream'

/**
 * Sets the planet's `upstream` remote: to `upstreamUrl`, or removed if that is empty or the same as origin. Undefined
 * leaves it alone (callers that do not know the project's upstream must not undo what others set up).
 */
async function configureUpstream(dir: string, upstreamUrl: string | undefined, originUrl: string) {
  if (upstreamUrl === undefined) return
  const has = (await git(dir, ['config', '--get', `remote.${UPSTREAM}.url`]).catch(() => '')).trim()
  const want = upstreamUrl.trim()
  if (!want || sameRepoUrl(want, originUrl)) {
    if (has) await git(dir, ['remote', 'remove', UPSTREAM])
    return
  }
  if (!has) await git(dir, ['remote', 'add', '--no-tags', UPSTREAM, want])
  else if (has !== want) await git(dir, ['remote', 'set-url', UPSTREAM, want])
  await git(dir, ['config', '--replace-all', `remote.${UPSTREAM}.fetch`, `+refs/heads/*:refs/remotes/${UPSTREAM}/*`])
}

const normalizeUrl = (u: string) => u.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
export const sameRepoUrl = (a: string, b: string) => normalizeUrl(a) === normalizeUrl(b)

/** True if the planet's `upstream` remote is not what the project wants (so a refresh is due whatever its age). */
async function upstreamOutOfDate(dir: string, upstreamUrl: string | undefined, originUrl: string): Promise<boolean> {
  if (upstreamUrl === undefined) return false
  const has = (await git(dir, ['config', '--get', `remote.${UPSTREAM}.url`]).catch(() => '')).trim()
  const want = upstreamUrl.trim() && !sameRepoUrl(upstreamUrl, originUrl) ? upstreamUrl.trim() : ''
  return has !== want
}

/** The commit the planet's HEAD (the remote's default branch, as last fetched) is at, or undefined if there is no planet yet. */
export async function planetHeadSha(root: string, gitUrl: string): Promise<string | undefined> {
  const dir = planetPath(root, gitUrl)
  if (!fs.existsSync(dir)) return undefined
  try {
    const sha = (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'], 10000)).trim()
    return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : undefined
  } catch {
    return undefined
  }
}

export async function planetHealthy(dir: string): Promise<boolean> {
  if (!fs.existsSync(dir)) return false
  try {
    return (await git(dir, ['rev-parse', '--is-bare-repository'], 10000)).trim() === 'true'
  } catch {
    return false
  }
}

/**
 * Points the planet's HEAD at the remote's current default branch, so new checkouts start on it. (The planet never
 * prunes, so after the remote changes its default the old branch still exists and HEAD would silently stay on it.)
 * Skipped when the remote cannot be reached.
 */
async function followRemoteHead(dir: string) {
  try {
    const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(await git(dir, ['ls-remote', '--symref', 'origin', 'HEAD']))
    if (!m) return
    await git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${m[1]}`], 10000) // only if we actually have that branch
    await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${m[1]}`])
  } catch { /* offline, empty remote, or unknown branch: leave HEAD as it is */ }
}

/** When each planet was last brought up to date (or an attempt was made), so background refreshes can be throttled. */
const refreshedAt = new Map<string, number>()

/**
 * Updates the project's planet from its remote unless that was done less than `maxAgeMs` ago (by anything: a new task,
 * the file browser, an earlier refresh). Does nothing if the project has no planet yet. Resolves true if it updated.
 * An unreachable remote still counts as an attempt, so being offline does not mean retrying on every call.
 */
export async function refreshPlanetIfStale(root: string, gitUrl: string, maxAgeMs: number, upstreamUrl?: string): Promise<boolean> {
  const dir = planetPath(root, gitUrl)
  if (!fs.existsSync(dir)) return false
  // A changed upstream is picked up at once; otherwise only once the planet is old enough.
  if (Date.now() - (refreshedAt.get(dir) ?? 0) < maxAgeMs && !(await upstreamOutOfDate(dir, upstreamUrl, gitUrl))) return false
  await ensurePlanet(root, gitUrl, () => {}, undefined, upstreamUrl)
  return true
}

/** Configures the planet's upstream remote and fetches it. Never fatal: upstream being unreachable leaves what we had. */
async function fetchUpstream(dir: string, originUrl: string, upstreamUrl: string | undefined, onProgress: (line: string) => void, signal?: AbortSignal) {
  try {
    await configureUpstream(dir, upstreamUrl, originUrl)
    if (!(await git(dir, ['config', '--get', `remote.${UPSTREAM}.url`]).catch(() => '')).trim()) return
    onProgress('Updating upstream history')
    await gitStreaming(['fetch', '--progress', '--no-tags', UPSTREAM], dir, onProgress, signal)
  } catch (e) {
    if (signal?.aborted) throw e
    onProgress(`Could not update upstream (${(e as Error).message.split('\n')[0]}); using what is already here`)
  }
}

/**
 * Makes sure the planet exists and is up to date, creating it on first use. Returns its path.
 * A failed refresh is not fatal when a planet already exists (e.g. offline): we carry on with what we have.
 */
export function ensurePlanet(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}, signal?: AbortSignal, upstreamUrl?: string): Promise<string> {
  const dir = planetPath(root, gitUrl)
  return withLock(dir, async () => {
    if (fs.existsSync(dir) && !(await planetHealthy(dir))) {
      // Never delete something that may hold the only copy of history; move it aside and rebuild.
      safeRename(dir, `${dir}.corrupt-${Date.now()}`)
    }
    if (!fs.existsSync(dir)) {
      onProgress(`Setting up shared history for ${repoNameFromUrl(gitUrl)} (one time per project)`)
      fs.mkdirSync(path.dirname(dir), { recursive: true })
      try {
        await gitStreaming(['clone', '--bare', '--progress', '--', gitUrl, dir], undefined, onProgress, signal)
        await configurePlanet(dir)
        await followRemoteHead(dir)
        refreshedAt.set(dir, Date.now())
      } catch (e) {
        safeRm(dir)
        throw e
      }
      await fetchUpstream(dir, gitUrl, upstreamUrl, onProgress, signal)
      return dir
    }
    await configurePlanet(dir) // (re)applies the protection, in case it was edited or an old planet lacks it
    refreshedAt.set(dir, Date.now())
    onProgress('Updating shared history')
    try {
      // No --prune: deleting a ref would also delete its reflog, and with it the protection for rewritten history.
      await gitStreaming(['fetch', '--progress', 'origin'], dir, onProgress, signal)
      await followRemoteHead(dir)
    } catch (e) {
      if (signal?.aborted) throw e
      onProgress(`Could not update shared history (${(e as Error).message.split('\n')[0]}); using what is already here`)
    }
    await fetchUpstream(dir, gitUrl, upstreamUrl, onProgress, signal)
    return dir
  })
}

/** Updates the project's planet from its remote, then lists the paths of every file committed at the planet's HEAD (sorted). */
export async function listPlanetFiles(root: string, gitUrl: string, onProgress: (line: string) => void = () => {}): Promise<string[]> {
  const dir = await ensurePlanet(root, gitUrl, onProgress)
  const out = await git(dir, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], 60000)
  return out.split('\0').filter(Boolean).sort()
}

export interface ContentMatch { path: string; line: number; text: string }
export interface ContentSearchResult { matches: ContentMatch[]; /** True if there were more matches than the cap. */ truncated: boolean }

export const MAX_CONTENT_MATCHES = 500
const MAX_MATCH_TEXT = 300

/**
 * Finds `query` literally (not as a pattern) in the text files of a git repository using git grep (binary files are
 * skipped). With `tree` it searches that committed tree (e.g. "HEAD", which also works in a bare repository); without,
 * the working copy including untracked files that aren't ignored. Stops early once it has enough matches.
 */
export function grepLiteral(dir: string, query: string, matchCase: boolean, tree?: string): Promise<ContentSearchResult> {
  if (typeof query !== 'string' || !query || query.length > 200 || /[\0\r\n]/.test(query)) return Promise.reject(new Error('Invalid search text'))
  return new Promise((resolve, reject) => {
    const args = ['grep', '-F', '-I', '-n', '-z', '--no-color', ...(matchCase ? [] : ['-i']), ...(tree ? [] : ['--untracked']), '-e', query, ...(tree ? [tree] : [])]
    const child = spawn('git', args, { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
    const prefix = tree ? `${tree}:` : ''
    const matches: ContentMatch[] = []
    let pending = '', err = '', truncated = false, done = false
    const timer = setTimeout(() => child.kill(), 60000)
    const take = (record: string) => {
      const parts = record.split('\0')
      if (parts.length < 3 || !parts[0].startsWith(prefix)) return
      if (matches.length >= MAX_CONTENT_MATCHES) { truncated = true; return }
      matches.push({ path: parts[0].slice(prefix.length), line: Number(parts[1]), text: parts.slice(2).join('\0').slice(0, MAX_MATCH_TEXT) })
    }
    child.stdout.on('data', (d: Buffer) => {
      pending += d.toString('utf8')
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const l of lines) take(l)
      if (truncated && !done) child.kill() // enough: no need to read the rest of a huge result
    })
    child.stderr.on('data', (d: Buffer) => { err += d.toString() })
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      done = true
      if (pending) take(pending)
      if (truncated || code === 0 || code === 1) return resolve({ matches, truncated })
      reject(new Error(err.trim() || `git grep failed (${code})`))
    })
  })
}

/** Searches the file contents at the planet's HEAD for literal text. Does not update the planet; list the files first for that. */
export function searchPlanetContent(root: string, gitUrl: string, query: string, matchCase: boolean): Promise<ContentSearchResult> {
  const dir = planetPath(root, gitUrl)
  if (!fs.existsSync(dir)) return Promise.reject(new Error('This project has not been fetched yet; open its files first'))
  return grepLiteral(dir, query, matchCase, 'HEAD')
}

/** A file's content as the editor needs it. `version` identifies exactly these bytes, so a later save can tell if they changed. */
export type FileRead =
  | { kind: 'text'; text: string; version: string }
  | { kind: 'binary' }
  | { kind: 'large'; size: number }

export const MAX_FILE_BYTES = 2 * 1024 * 1024

/** Classifies raw bytes: too big, binary (NUL bytes or not valid UTF-8), or text. */
export function classifyFile(buf: Buffer): FileRead {
  if (buf.length > MAX_FILE_BYTES) return { kind: 'large', size: buf.length }
  if (buf.subarray(0, 8000).includes(0)) return { kind: 'binary' }
  const text = buf.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(buf)) return { kind: 'binary' }
  return { kind: 'text', text, version: createHash('sha1').update(buf).digest('hex') }
}

/** Reads one file as committed at the planet's HEAD (read-only: nothing here can change the planet). */
export function readPlanetFile(root: string, gitUrl: string, file: string): Promise<FileRead> {
  const dir = planetPath(root, gitUrl)
  if (!fs.existsSync(dir)) return Promise.reject(new Error('This project has not been fetched yet; open its files first'))
  if (typeof file !== 'string' || !file || file.includes('\0') || file.startsWith('/') || file.split('/').includes('..')) return Promise.reject(new Error('Invalid file path'))
  return new Promise((resolve, reject) =>
    execFile('git', ['cat-file', 'blob', `HEAD:${file}`], { cwd: dir, env: ENV, encoding: 'buffer', maxBuffer: MAX_FILE_BYTES + 1024 * 1024, timeout: 30000 }, (err, stdout, stderr) =>
      err && !(err as NodeJS.ErrnoException & { code?: string }).code?.toString().startsWith('ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        ? reject(new Error(stderr.toString().trim() || err.message))
        : resolve(err ? { kind: 'large', size: MAX_FILE_BYTES + 1 } : classifyFile(stdout))),
  )
}

/** The remote a satellite uses to read its planet, and the refs it keeps what it learns there in. */
export const PLANET_REMOTE = 'planet'

/**
 * Gives a satellite the remotes described at the top of this file: `origin` (the project's repository), `upstream`
 * (when the project has one that differs from origin; undefined leaves any alone) and `planet`, a read-only view of
 * the local bare repository. Safe to repeat.
 */
export async function configureSatelliteRemotes(cwd: string, planetDir: string, originUrl: string, upstreamUrl?: string) {
  await git(cwd, ['remote', 'set-url', 'origin', originUrl])
  const want = upstreamUrl?.trim() ?? ''
  if (upstreamUrl !== undefined && want && !sameRepoUrl(want, originUrl)) {
    const has = (await git(cwd, ['config', '--get', `remote.${UPSTREAM}.url`]).catch(() => '')).trim()
    if (!has) await git(cwd, ['remote', 'add', '--no-tags', UPSTREAM, want])
    else if (has !== want) await git(cwd, ['remote', 'set-url', UPSTREAM, want])
  }
  const has = (await git(cwd, ['config', '--get', `remote.${PLANET_REMOTE}.url`]).catch(() => '')).trim()
  if (!has) await git(cwd, ['remote', 'add', '--no-tags', PLANET_REMOTE, planetDir])
  else if (path.resolve(has) !== path.resolve(planetDir)) await git(cwd, ['remote', 'set-url', PLANET_REMOTE, planetDir])
  // Only upstream's branches are taken from the planet. origin/* is kept by the checkout's own fetches: the planet never
  // prunes, so mirroring its heads would bring back branches deleted from origin.
  await git(cwd, ['config', '--replace-all', `remote.${PLANET_REMOTE}.fetch`, `+refs/remotes/${UPSTREAM}/*:refs/remotes/${PLANET_REMOTE}/${UPSTREAM}/*`])
  await git(cwd, ['config', `remote.${PLANET_REMOTE}.pushurl`, 'tuska-the-planet-is-read-only']) // a push to this can only fail
}

/** Brings a satellite's view of upstream up to date from its planet (local, so quick and offline-safe). Failures are ignored. */
export async function fetchFromPlanet(cwd: string): Promise<boolean> {
  if (!(await git(cwd, ['config', '--get', `remote.${PLANET_REMOTE}.url`]).catch(() => '')).trim()) return false
  return git(cwd, ['fetch', '--quiet', '--no-tags', PLANET_REMOTE], 60000).then(() => true, () => false)
}

/**
 * Downloads the Git LFS files of the planet's HEAD into the planet, if the repository uses LFS. git-lfs looks in the
 * repositories a satellite borrows from, and links what it finds there instead of downloading it again, so each file is
 * fetched once per project. Never fatal: the checkout then downloads for itself, and reports why if it cannot.
 */
export async function cacheLargeFiles(planetDir: string, onProgress: (line: string) => void = () => {}, signal?: AbortSignal) {
  const usesLfs = await git(planetDir, ['grep', '-q', 'filter=lfs', 'HEAD', '--', ':(glob)**/.gitattributes']).then(() => true, () => false)
  if (!usesLfs) return
  try {
    await withLock(planetDir, () => gitStreaming(['lfs', 'fetch', 'origin', 'HEAD'], planetDir, onProgress, signal))
  } catch (e) {
    if (signal?.aborted) throw e
    onProgress(`Could not cache large files (${(e as Error).message.split('\n')[0]})`)
  }
}

/**
 * Makes a checkout leave Git LFS files as their small pointers instead of downloading them. Works without git-lfs
 * installed. `git lfs pull` in the checkout still fetches the real files later.
 */
async function skipLargeFileDownloads(cwd: string) {
  await git(cwd, ['config', 'filter.lfs.smudge', 'cat'])
  await git(cwd, ['config', 'filter.lfs.process', ''])
  await git(cwd, ['config', 'filter.lfs.required', 'false'])
}

/**
 * Creates a satellite at `dest` from the planet. Fetches and pushes from it go to `gitUrl`, never to the planet.
 * Files are only written out once the remotes are set: git-lfs downloads from `origin`, and the planet holds no LFS
 * files, so checking out as part of the clone would fail for any repository using it.
 */
export async function createSatellite(planetDir: string, dest: string, gitUrl: string, onProgress: (line: string) => void = () => {}, signal?: AbortSignal, upstreamUrl?: string, skipLargeFiles = false) {
  onProgress('Cloning satellite from local planet copy')
  await gitStreaming(['clone', '--shared', '--no-checkout', '--progress', '--', planetDir, dest], undefined, onProgress, signal)
  await configureSatelliteRemotes(dest, planetDir, gitUrl, upstreamUrl)
  await fetchFromPlanet(dest) // upstream's branches, as the planet last saw them
  try {
    // Sync with the real remote and drop remote-tracking branches deleted upstream. Quick: nearly all objects are already shared.
    await gitStreaming(['fetch', '--prune', '--progress', 'origin'], dest, onProgress, signal)
  } catch (e) {
    if (signal?.aborted) throw e
    onProgress(`Could not reach the remote (${(e as Error).message.split('\n')[0]}); the checkout is as of the last update`)
  }
  if (skipLargeFiles) await skipLargeFileDownloads(dest)
  else await cacheLargeFiles(planetDir, onProgress, signal)
  // An empty repository has nothing to write out.
  if (await git(dest, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false)) {
    await gitStreaming(['read-tree', '-m', '-u', '-v', 'HEAD'], dest, onProgress, signal)
  }
}

/** The commits with no parent in a repository (all branches and tags): its history's identity. Two repositories with none in common are unrelated. */
export async function rootCommits(dir: string): Promise<Set<string>> {
  const out = await git(dir, ['rev-list', '--max-parents=0', '--all'], 120_000).catch(() => '')
  return new Set(out.split('\n').map((l) => l.trim()).filter(Boolean))
}

/**
 * Re-points a satellite from one remote URL to another and makes the new planet the one it reports (the first line of
 * its alternates file, which `planetOf` and `repairSatellite` read). The old planet stays listed second, because the
 * satellite may hold references to objects only it has. Does nothing if the satellite's origin is not `oldUrl`.
 */
export async function repointSatellite(cwd: string, oldUrl: string, newUrl: string, newPlanetDir: string): Promise<boolean> {
  const current = (await git(cwd, ['config', '--get', 'remote.origin.url']).catch(() => '')).trim()
  if (current !== oldUrl) return false
  await git(cwd, ['remote', 'set-url', 'origin', newUrl])
  if ((await git(cwd, ['config', '--get', `remote.${PLANET_REMOTE}.url`]).catch(() => '')).trim()) await git(cwd, ['remote', 'set-url', PLANET_REMOTE, path.resolve(newPlanetDir)])
  const alt = path.join(cwd, '.git', 'objects', 'info', 'alternates')
  const line = path.join(path.resolve(newPlanetDir), 'objects')
  const lines = fs.existsSync(alt) ? fs.readFileSync(alt, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []
  if (lines.length && !lines.some((l) => path.resolve(l) === line)) safeWrite(alt, [line, ...lines].join('\n') + '\n')
  return true
}

/** Reads the planet a satellite borrows from, if any (older full-clone checkouts and detached satellites have none). */
export function planetOf(cwd: string): string | undefined {
  try {
    const first = fs.readFileSync(path.join(cwd, '.git', 'objects', 'info', 'alternates'), 'utf8').split('\n').map((s) => s.trim()).find(Boolean)
    return first ? path.dirname(first) : undefined
  } catch {
    return undefined
  }
}

/**
 * Safeguard: if a satellite's planet has gone missing (e.g. deleted by hand), recreate it at the same path.
 * Because objects are content-addressed this heals every satellite that pointed at it. Returns true if it rebuilt.
 */
export async function repairSatellite(root: string, cwd: string, onProgress: (line: string) => void = () => {}): Promise<boolean> {
  const planetDir = planetOf(cwd)
  if (!planetDir || (await planetHealthy(planetDir))) return false
  const url = (await git(cwd, ['config', '--get', 'remote.origin.url'])).trim()
  if (path.resolve(planetPath(root, url)) !== path.resolve(planetDir)) {
    throw new Error('The shared history for this checkout is missing and cannot be restored automatically')
  }
  await ensurePlanet(root, url, onProgress)
  return true
}

/**
 * Makes a satellite fully self-contained: copies what it borrows into itself, then drops the link. Do this before
 * deleting a planet. Returns false if the satellite was already independent.
 */
export async function detachFromPlanet(cwd: string): Promise<boolean> {
  const alt = path.join(cwd, '.git', 'objects', 'info', 'alternates')
  if (!fs.existsSync(alt)) return false
  await git(cwd, ['repack', '-a', '-d', '-q'], 15 * 60_000)
  safeRm(alt, { force: false })
  await git(cwd, ['fsck', '--connectivity-only'], 15 * 60_000) // refuse to report success if anything is missing
  return true
}
