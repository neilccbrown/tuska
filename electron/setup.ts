import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathWith, resolveBinary } from './bin'
import { buildEnv } from './env'
import { git, gitDestructive } from './planet'
import { safeAppend } from './safeRm'
import { allocatePort } from './ports'
import { killCopies, lowerPriority, markInstalled, seedFromDonor } from './seedInstall'
import { findSetupDonors, markSetupDone, scriptHash, setupScriptFor, TUSKA_DIR } from './setupScript'
import type { RepoWorkflow } from './workflow'

/**
 * Getting a new checkout ready to work in: install its dependencies, and, for a web app, give it its own dev-server port.
 *
 * Nothing here may leave a change that could get committed. Installs are "frozen" (they never rewrite a lockfile),
 * anything an install modifies in a tracked file is put back, and anything new it creates is hidden from git through
 * the checkout's private .git/info/exclude (which is never committed).
 */

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun'

export interface InstallPlan {
  manager: PackageManager
  args: string[]
  /** Human-readable, e.g. "npm ci". */
  label: string
  /** True if a lockfile exists, so the install is exactly reproducible and cannot rewrite it. */
  frozen: boolean
}

const readJson = (file: string): any => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return undefined }
}

/** The few facts about a project's top-level files that detection needs, from a folder or straight from git history. */
export interface RepoFiles {
  has(name: string): boolean
  /** The parsed package.json, or undefined if there is none (or it is not JSON). */
  packageJson(): any
}

const folderFiles = (cwd: string): RepoFiles => ({
  has: (f) => fs.existsSync(path.join(cwd, f)),
  packageJson: () => readJson(path.join(cwd, 'package.json')),
})

/** Reads a bare repository (the planet) at its current HEAD, with no working copy needed. Empty if HEAD has nothing. */
export async function repoFilesFromGit(gitDir: string): Promise<RepoFiles> {
  let names = new Set<string>()
  try { names = new Set((await git(gitDir, ['ls-tree', '--name-only', 'HEAD'])).split('\n').filter(Boolean)) } catch { /* an empty repository */ }
  let pkg: any
  if (names.has('package.json')) {
    try { pkg = JSON.parse(await git(gitDir, ['show', 'HEAD:package.json'])) } catch { /* not valid JSON */ }
  }
  return { has: (f) => names.has(f), packageJson: () => pkg }
}

/** Chooses the package manager and the command, from the lockfile (or the `packageManager` field). Undefined if not a Node project. */
export function planInstall(where: string | RepoFiles, env: NodeJS.ProcessEnv = process.env): InstallPlan | undefined {
  const files = typeof where === 'string' ? folderFiles(where) : where
  const has = files.has
  const pkg = files.packageJson()
  if (!pkg) return undefined

  const declared: string | undefined = typeof pkg.packageManager === 'string' ? pkg.packageManager : undefined
  const fromField = declared?.split('@')[0]
  let manager: PackageManager
  let frozen = true
  if (has('bun.lock') || has('bun.lockb')) manager = 'bun'
  else if (has('pnpm-lock.yaml')) manager = 'pnpm'
  else if (has('yarn.lock')) manager = 'yarn'
  else if (has('package-lock.json') || has('npm-shrinkwrap.json')) manager = 'npm'
  else {
    frozen = false
    manager = fromField === 'pnpm' || fromField === 'yarn' || fromField === 'bun' ? fromField : 'npm'
  }
  const berry = manager === 'yarn' && (has('.yarnrc.yml') || (!!declared && /^yarn@([2-9]|\d{2,})/.test(declared)))

  let args: string[]
  switch (manager) {
    case 'npm': args = frozen ? ['ci'] : ['install', '--no-package-lock']; break
    case 'pnpm': args = frozen ? ['install', '--frozen-lockfile'] : ['install', '--lockfile=false']; break
    case 'bun': args = frozen ? ['install', '--frozen-lockfile'] : ['install', '--no-save']; break
    case 'yarn': args = berry ? (frozen ? ['install', '--immutable'] : ['install']) : (frozen ? ['install', '--frozen-lockfile'] : ['install', '--no-lockfile']); break
  }
  // Optional safety valve: skip every package's install scripts (they can be needed, e.g. to fetch native binaries).
  if (env.TUSKA_IGNORE_INSTALL_SCRIPTS === '1' && !berry) args = [...args, '--ignore-scripts']
  return { manager, args, label: `${manager} ${args.join(' ')}`, frozen }
}

export interface WebApp {
  framework: string
  /** package.json scripts that start a dev server (e.g. "dev", "serve:python"). */
  scripts: string[]
}

/** In priority order: the first whose package is a dependency names the framework. */
const FRAMEWORKS: [string, string][] = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['astro', 'Astro'],
  ['@angular/cli', 'Angular'],
  ['@vue/cli-service', 'Vue CLI'],
  ['react-scripts', 'Create React App'],
  ['vite', 'Vite'],
  ['webpack-dev-server', 'webpack'],
  ['parcel', 'Parcel'],
]

/** Recognises a web app: a known dev-server framework plus at least one script that starts it. */
export function detectWebApp(where: string | RepoFiles): WebApp | undefined {
  const pkg = (typeof where === 'string' ? folderFiles(where) : where).packageJson()
  if (!pkg) return undefined
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const found = FRAMEWORKS.find(([dep]) => dep in deps)
  const scripts = Object.keys(pkg.scripts ?? {}).filter((k) => /^(dev|serve|start)(:|$)/.test(k))
  return found && scripts.length ? { framework: found[1], scripts } : undefined
}

/** Script names that start a dev server, best guess first: `dev`, `start`, `serve`, then the rest, with test/build variants last. */
export function rankDevScripts(scripts: string[]): string[] {
  const rank = (s: string) => (s === 'dev' ? 0 : s === 'start' ? 1 : s === 'serve' ? 2 : /test|e2e|dist|playwright|auth|mock|prod/i.test(s) ? 4 : 3)
  return scripts.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s)
}

/** The commands a user would probably type to start the dev server, e.g. "npm run serve:python". */
export function suggestDevCommands(manager: PackageManager, scripts: string[]): string[] {
  return rankDevScripts(scripts).map((s) => `${manager} run ${s}`)
}

/**
 * The commands a user would probably type to run a project that is not a web app (a Gradle application, a Cargo binary,
 * a Go program, ...), best guess first. Unlike a dev server, such a command runs, finishes, and is run again.
 */
export function suggestRunCommands(files: RepoFiles, manager: PackageManager = 'npm'): string[] {
  const out: string[] = []
  const has = files.has
  if (has('gradlew')) out.push('./gradlew run')
  if (has('build.gradle') || has('build.gradle.kts') || has('settings.gradle') || has('settings.gradle.kts')) out.push('gradle run')
  if (has('pom.xml')) out.push('mvn compile exec:java')
  if (has('Cargo.toml')) out.push('cargo run')
  if (has('go.mod')) out.push('go run .')
  if (has('Package.swift')) out.push('swift run')
  if (has('mix.exs')) out.push('mix run')
  if (has('Makefile') || has('makefile') || has('GNUmakefile')) out.push('make run')
  if (has('main.py')) out.push('python3 main.py')
  else if (has('__main__.py')) out.push('python3 __main__.py')
  const scripts = files.packageJson()?.scripts
  if (scripts && typeof scripts === 'object' && 'start' in scripts && !detectWebApp(files)) out.push(`${manager} start`)
  return out
}

export interface SetupResult {
  /** Present when there was something to install. */
  install?: { command: string; ok: boolean; error?: string; skippedScripts?: boolean; /** The checkout whose node_modules was copied instead of installing. */ copiedFrom?: string }
  /** The last lines of the install output, kept so a failure can be diagnosed. */
  log: string[]
  webApp?: WebApp
  /** This task's own dev-server port; only for web apps. */
  devPort?: number
  /** Commands that probably start the project's dev server (e.g. "npm run dev"), best guess first; only for web apps. */
  devCommands?: string[]
  /** Commands that probably run the project (e.g. "./gradlew run"), best guess first. */
  runCommands?: string[]
  /** Why no port could be assigned. */
  portError?: string
  /** Tracked files an install had modified, which were put back. */
  restored: string[]
  /** New files and folders an install created, now hidden from git. */
  hidden: string[]
}

/** What a fresh clone looks like, without installing anything: is it a web project, and how is its dev server probably started? */
export interface ProjectDetection { webApp?: WebApp; devCommands: string[]; runCommands: string[]; workflow?: RepoWorkflow }

export function detectProject(files: RepoFiles): ProjectDetection {
  const webApp = detectWebApp(files)
  const manager = planInstall(files)?.manager ?? 'npm'
  return { webApp, devCommands: webApp ? suggestDevCommands(manager, webApp.scripts) : [], runCommands: suggestRunCommands(files, manager) }
}

const LOG_LINES = 200
const running = new Set<ChildProcess>()

/** Stops any installs still running (on quit). */
export function killSetups() {
  for (const c of running) killTree(c)
  running.clear()
  killCopies()
}

/** Kills a child and everything it started (which would otherwise carry on, keeping its pipes open). */
export function killTree(child: ChildProcess) {
  try {
    if (!child.pid) child.kill()
    else if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
    // Windows has no process groups, and killing a shell leaves its programs running. Synchronous, so it also works
    // while quitting. Not once the child has ended: its id may by then belong to something else.
    else if (child.exitCode === null && child.signalCode === null && spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).status !== 0) child.kill()
  } catch { child.kill() }
}

/**
 * Stops an agent's CLI. It is asked to stop, and stops the commands it is running itself. Windows has no way to ask: a
 * killed program is simply gone and what it started carries on, so the whole tree is killed there.
 */
export function stopAgent(child: ChildProcess, signal?: NodeJS.Signals, graceMs = STOP_GRACE_MS) {
  if (process.platform === 'win32') return killTree(child)
  child.kill(signal)
  stopping.add(child)
  child.once('exit', () => stopping.delete(child))
  // A program that ignores the request would otherwise stay "running" for ever: give it a moment, then kill it.
  const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, graceMs)
  timer.unref()
  child.once('exit', () => clearTimeout(timer))
}

/** Programs that have been asked to stop and have not yet. */
const stopping = new Set<ChildProcess>()

/** Kills, now, everything that was asked to stop and is still there. */
export function killStragglers() {
  for (const c of stopping) if (c.exitCode === null && c.signalCode === null) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  stopping.clear()
}

/** True while something that was asked to stop is still running. */
export const hasStragglers = () => stopping.size > 0

/**
 * On the way out: waits up to `ms` for what was asked to stop to do so (the agents stop the commands they started when they
 * are asked, which a kill gives them no chance to), then kills whatever is left. Resolves when none is running.
 */
export function finishStopping(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const end = Date.now() + ms
    const timer = setInterval(() => {
      if (stopping.size && Date.now() < end) return
      clearInterval(timer)
      killStragglers()
      resolve()
    }, 25)
  })
}

let watchdogPath: string | undefined
/** Where the watchdog program is (unpacked from the app's archive, which `node` cannot read from). */
export function setWatchdogPath(file: string | undefined) { watchdogPath = file }

/**
 * Has a separate small process kill `child` (and its process group) should the app be killed outright and so unable to.
 * Costs one idle process per run, which ends with it. Never throws: without it things are just as they were.
 */
export function guardAgainstOrphans(child: ChildProcess) {
  if (!watchdogPath || !child.pid) return
  try {
    const dog = spawn(process.execPath, [watchdogPath, String(process.pid), String(child.pid)], {
      detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: true, env: { ELECTRON_RUN_AS_NODE: '1' },
    })
    dog.on('error', () => { /* no watchdog: the run still works */ })
    dog.unref()
  } catch { /* as above */ }
}

/** How long an agent has to stop after being asked to, before it is killed. */
export const STOP_GRACE_MS = 5000

function runInstall(plan: InstallPlan, cwd: string, onLine: (line: string) => void, timeoutMs: number, baseEnv: NodeJS.ProcessEnv): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const bin = resolveBinary(plan.manager)
    if (!bin) return resolve({ ok: false, error: `${plan.manager} was not found. Install it (or enable corepack) and run \`${plan.label}\` in the checkout.` })
    const viaShell = process.platform === 'win32'
    // npm exports its resolved config as npm_config_* variables to anything started through `npm run`, so a launcher's
    // `ignore-scripts` from the user's ~/.npmrc would arrive here as an env var, outranking the project's own .npmrc.
    // Drop it so npm resolves it from the .npmrc files (project over user) as it would in a terminal.
    const installEnv = buildEnv('base', baseEnv)
    for (const k of Object.keys(installEnv)) if (k.toLowerCase() === 'npm_config_ignore_scripts') delete installEnv[k]
    // Through a shell the command line is just concatenated, so a path with a space ("C:\Program Files\nodejs\npm.cmd") must be quoted.
    const child = spawn(viaShell && /\s/.test(bin) ? `"${bin}"` : bin, plan.args, {
      cwd,
      // Windows' .cmd shims can only be started through a shell; the arguments are fixed, never user input.
      shell: viaShell,
      // The user's own npm configuration (registry, auth...) is inherited and respected, `ignore-scripts` via the .npmrc files rather than an inherited env var.
      env: {
        ...installEnv,
        PATH: pathWith(bin, baseEnv),
        CI: '1', NO_COLOR: '1', FORCE_COLOR: '0',
        npm_config_fund: 'false', npm_config_audit: 'false', npm_config_update_notifier: 'false',
        ADBLOCK: '1', DISABLE_OPENCOLLECTIVE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group (POSIX), so a timeout can stop the install scripts npm spawned too.
      detached: process.platform !== 'win32',
    })
    lowerPriority(child)
    running.add(child)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; killTree(child) }, timeoutMs)
    const pending = { out: '', err: '' }
    const feed = (key: 'out' | 'err') => (c: Buffer) => {
      pending[key] += c.toString('utf8')
      const parts = pending[key].split(/\r?\n|\r/)
      pending[key] = parts.pop() ?? ''
      for (const l of parts) if (l.trim()) onLine(l.trimEnd())
    }
    child.stdout!.on('data', feed('out'))
    child.stderr!.on('data', feed('err'))
    child.on('error', (e) => { clearTimeout(timer); running.delete(child); resolve({ ok: false, error: e.message }) })
    child.on('close', (code, signal) => {
      clearTimeout(timer); running.delete(child)
      for (const k of ['out', 'err'] as const) if (pending[k].trim()) onLine(pending[k].trimEnd())
      if (code === 0) resolve({ ok: true })
      else resolve({ ok: false, error: timedOut ? `${plan.label} did not finish within ${Math.round(timeoutMs / 60000)} minutes` : signal ? `${plan.label} was stopped (${signal})` : `${plan.label} failed (exit code ${code})` })
    })
  })
}

/**
 * Runs the project's own setup script in the checkout. Its output streams to `onLine`. It is told where the checkout is,
 * whether it is being made ahead of a task (`pool`) or for one (`task`), and which finished checkouts it may copy from.
 */
function runSetupScript(script: string, cwd: string, donors: string[], phase: 'pool' | 'task', onLine: (line: string) => void, timeoutMs: number, baseEnv: NodeJS.ProcessEnv): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const label = `${TUSKA_DIR}/${path.basename(script)}`
    const win = process.platform === 'win32'
    const opts = {
      cwd,
      env: {
        ...buildEnv('base', baseEnv),
        CI: '1', NO_COLOR: '1', FORCE_COLOR: '0',
        TUSKA_CHECKOUT: cwd, TUSKA_PHASE: phase, TUSKA_DONORS: donors.join(path.delimiter),
      },
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
    // A .bat file can only be started through the shell (the path is quoted for a space); a .sh file need not be executable.
    const child = win ? spawn(`"${script}"`, [], { ...opts, shell: true }) : spawn('sh', [script], { ...opts, detached: true })
    lowerPriority(child)
    running.add(child)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; killTree(child) }, timeoutMs)
    const pending = { out: '', err: '' }
    const feed = (key: 'out' | 'err') => (c: Buffer) => {
      pending[key] += c.toString('utf8')
      const parts = pending[key].split(/\r?\n|\r/)
      pending[key] = parts.pop() ?? ''
      for (const l of parts) if (l.trim()) onLine(l.trimEnd())
    }
    child.stdout!.on('data', feed('out'))
    child.stderr!.on('data', feed('err'))
    child.on('error', (e) => { clearTimeout(timer); running.delete(child); resolve({ ok: false, error: e.message }) })
    child.on('close', (code, signal) => {
      clearTimeout(timer); running.delete(child)
      for (const k of ['out', 'err'] as const) if (pending[k].trim()) onLine(pending[k].trimEnd())
      if (code === 0) resolve({ ok: true })
      else resolve({ ok: false, error: timedOut ? `${label} did not finish within ${Math.round(timeoutMs / 60000)} minutes` : signal ? `${label} was stopped (${signal})` : `${label} failed (exit code ${code})` })
    })
  })
}

/** Appends to the checkout's private ignore file (.git/info/exclude), which is never committed. */
function hide(cwd: string, entries: string[]) {
  if (!entries.length) return
  const file = path.join(cwd, '.git', 'info', 'exclude')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const lines = new Set(existing.split('\n'))
  const add = entries.map((e) => `/${e}`).filter((e) => !lines.has(e))
  if (add.length) safeAppend(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}# added by tuska: created by the dependency install\n${add.join('\n')}\n`)
}

/** Puts back tracked files an install modified, and hides new files it created. Returns what it did. */
export async function tidyAfterInstall(cwd: string): Promise<{ restored: string[]; hidden: string[] }> {
  // `-z` gives exact, unquoted paths. Entries look like "XY path" (renames add a second path, which we skip).
  const entries = (await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=normal'])).split('\0').filter(Boolean)
  const restored: string[] = []
  const hidden: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2)
    const file = entries[i].slice(3)
    if (code[0] === 'R' || code[0] === 'C') { i++; continue }
    if (code === '??') hidden.push(file.replace(/\/$/, ''))
    else if (code[1] === 'M' || code[1] === 'D') restored.push(file)
  }
  // The checkout is brand new and nothing else has touched it, so these changes can only have come from the install.
  if (restored.length) await gitDestructive(cwd, ['checkout', '--', ...restored])
  hide(cwd, hidden)
  return { restored, hidden }
}

export interface SetupOptions {
  /** Dev-server ports already assigned to any task, so a new one is unique. */
  takenPorts?: number[]
  onProgress?: (line: string) => void
  timeoutMs?: number
  /** Environment for the install (default: this process's). */
  env?: NodeJS.ProcessEnv
  /**
   * Which part to do: 'install' (dependencies only, no dev-server port), 'port' (the dev-server port only, for a
   * checkout whose dependencies are already installed) or 'all' (the default).
   */
  phase?: 'install' | 'port' | 'all'
  /** Copy the node_modules of a sibling checkout with an identical install instead of installing (see seedInstall.ts). */
  fastInstall?: boolean
  /** The user trusts this project, so its `.tuska/setup.sh` / `setup.bat` may run. Without it the script is ignored. */
  trusted?: boolean
}

/** Installs dependencies and, for a web app, assigns a dev-server port. Never rejects because an install failed: that is in the result. */
export async function setupCheckout(cwd: string, opts: SetupOptions = {}): Promise<SetupResult> {
  const onProgress = opts.onProgress ?? (() => {})
  const result: SetupResult = { log: [], restored: [], hidden: [] }
  const note = (line: string) => { result.log.push(line); if (result.log.length > LOG_LINES) result.log.shift(); onProgress(line) }

  const plan = planInstall(cwd, opts.env)
  result.webApp = detectWebApp(cwd)
  result.runCommands = suggestRunCommands(folderFiles(cwd), plan?.manager ?? 'npm')

  const phase = opts.phase ?? 'all'
  const found = phase === 'port' ? undefined : setupScriptFor(cwd)
  const script = opts.trusted ? found : undefined
  if (found && !script) onProgress(`Not running ${TUSKA_DIR}/${path.basename(found)}: the project is not trusted (see its settings). Doing the default install.`)
  if ((script || plan) && phase !== 'port') {
    if (script) {
      // The script replaces the default install (it can run `npm ci` itself).
      const label = `${TUSKA_DIR}/${path.basename(script)}`
      const hash = scriptHash(script)
      const donors = hash ? findSetupDonors(cwd, hash) : []
      onProgress(`Running ${label}${donors.length ? ` (${donors.length} checkout${donors.length === 1 ? '' : 's'} it may copy from)` : ''}`)
      const r = await runSetupScript(script, cwd, donors, phase === 'install' ? 'pool' : 'task', note, opts.timeoutMs ?? 20 * 60_000, opts.env ?? process.env)
      if (r.ok && hash) markSetupDone(cwd, hash)
      result.install = { command: label, ok: r.ok, error: r.error }
    } else if (plan) {
      const copiedFrom = opts.fastInstall ? await seedFromDonor(cwd, plan.label, plan.manager, plan.frozen) : undefined
      if (copiedFrom) onProgress(`Copied the dependencies from a matching checkout (${copiedFrom}) instead of running ${plan.label}`)
      else onProgress(`Installing dependencies: ${plan.label}`)
      const r: { ok: boolean; error?: string } = copiedFrom ? { ok: true } : await runInstall(plan, cwd, note, opts.timeoutMs ?? 20 * 60_000, opts.env ?? process.env)
      if (r.ok && !copiedFrom) markInstalled(cwd, plan.label) // lets a later checkout copy this install
      result.install = { command: plan.label, ok: r.ok, error: r.error, skippedScripts: plan.args.includes('--ignore-scripts') || undefined, copiedFrom }
    }
    try {
      const tidy = await tidyAfterInstall(cwd)
      result.restored = tidy.restored
      result.hidden = tidy.hidden
      if (tidy.restored.length) onProgress(`Put back ${tidy.restored.length} file${tidy.restored.length === 1 ? '' : 's'} the install had modified: ${tidy.restored.join(', ')}`)
    } catch (e) {
      onProgress(`Could not tidy up after the install: ${(e as Error).message.split('\n')[0]}`)
    }
  }

  if (result.webApp) {
    try {
      result.devCommands = suggestDevCommands(plan?.manager ?? 'npm', result.webApp.scripts)
      if (phase === 'install') return result // the port is chosen when the task is made
      result.devPort = await allocatePort(opts.takenPorts ?? [])
      onProgress(`Dev server port for this task: ${result.devPort}`)
    } catch (e) {
      result.portError = (e as Error).message
    }
  }
  return result
}

// ---- Telling the agent about its port ----

/** The environment that gives an agent run its port and loads the guard that moves dev servers onto it. */
export function devServerEnv(port: number, guardPath: string | undefined, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { PORT: String(port), TUSKA_PORT: String(port) }
  // Only if the guard really exists: a missing --require target would stop every Node process the agent starts.
  if (guardPath && fs.existsSync(guardPath)) {
    const quoted = `--require "${guardPath.replace(/(["\\])/g, '\\$1')}"`
    env.NODE_OPTIONS = [base.NODE_OPTIONS, quoted].filter(Boolean).join(' ')
  }
  return env
}

/** A paragraph for the agent's system prompt: which port is its own and how dev servers get onto it. */
export function devServerNote(cwd: string, port: number): string {
  const web = detectWebApp(cwd)
  const lines = [
    `This task has its own dev-server port: ${port}. It is reserved for this task and unique across every project and task in this IDE, so several tasks can run dev servers at the same time.`,
    `- The environment variables PORT and TUSKA_PORT are already set to ${port}.`,
    `- Dev servers you start here (Vite, Next.js, webpack, Vue CLI, Angular, Astro, Nuxt, Parcel, serve) are automatically moved to port ${port}, even when a package.json script hard-codes another (for example "--port 8081"). After starting one, use http://localhost:${port}/ and not the port written in the script.`,
    '- Never edit tracked files (package.json, vite/webpack config, .env files, test configs...) just to change a port. Nothing port-related may end up in a commit.',
    "- This IDE may already be running the project's dev server on that port for this task. Check (for example with curl) before starting another one, which would fail because the port is taken.",
    '- A test setup that waits for a hard-coded port will not find the server there. Start the server yourself and give the tests the real URL or port (for example BASE_URL), or tell the user.',
  ]
  if (web) lines.push(`This looks like a ${web.framework} project. Scripts that start a dev server: ${web.scripts.slice(0, 8).join(', ')}.`)
  return lines.join('\n')
}
