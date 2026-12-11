import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRm, safeRmAsync, safeWrite } from './safeRm'

/**
 * "Speed up npm installation": instead of running `npm ci` in a new checkout, copy the `node_modules` of a sibling checkout
 * (another task of the same project) that was installed from exactly the same package.json and lockfile, then still tidy
 * up as after a normal install. Copying is several times faster than installing, most of all on Windows, where an install
 * writes tens of thousands of small files, each of which the virus scanner looks at.
 *
 * It is deliberately conservative. A copy is only made when the result must be what `npm ci` would have made:
 *  - npm, from a lockfile, with no workspaces (their packages have node_modules of their own);
 *  - nothing in the project's own install scripts (they may set things up per checkout, such as git hooks);
 *  - the donor was installed here, from the same files, command, platform and CPU, and has not been changed since (npm
 *    rewrites node_modules/.package-lock.json whenever anything is installed, removed or updated, so its hash tells).
 * Anything else, or any failure, just means the normal install runs.
 */

const MARKER = '.tuska-install.json'
const HIDDEN_LOCKFILE = '.package-lock.json'
/** Scripts npm runs for the project itself during `npm ci`. */
const ROOT_INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare']

interface Marker { key: string; tree: string }

const sha = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex')
const read = (file: string): Buffer | undefined => { try { return fs.readFileSync(file) } catch { return undefined } }

/** Why a checkout's install can never be copied (or be a donor), or undefined if it can. Pure, so it can be tested. */
export function seedBlocker(manager: string, frozen: boolean, pkg: any): string | undefined {
  if (manager !== 'npm') return 'only npm installs are copied'
  if (!frozen) return 'there is no lockfile to tell that the installs are the same'
  if (!pkg || typeof pkg !== 'object') return 'no package.json'
  if (pkg.workspaces) return 'workspaces have node_modules of their own'
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
  const own = ROOT_INSTALL_SCRIPTS.find((s) => typeof scripts[s] === 'string')
  if (own) return `the project has its own "${own}" script`
  return undefined
}

/** Identifies what an install produces: the same key means the same node_modules. Undefined if the files cannot be read. */
export function installKey(cwd: string, command: string): string | undefined {
  const pkg = read(path.join(cwd, 'package.json'))
  const lock = read(path.join(cwd, 'package-lock.json')) ?? read(path.join(cwd, 'npm-shrinkwrap.json'))
  if (!pkg || !lock) return undefined
  return sha(JSON.stringify([sha(pkg), sha(lock), command, process.platform, process.arch]))
}

const treeHash = (nodeModules: string): string | undefined => {
  const lock = read(path.join(nodeModules, HIDDEN_LOCKFILE))
  return lock ? sha(lock) : undefined
}

/** After a successful install: records what it was made from, so a later checkout can copy it. Never throws. */
export function markInstalled(cwd: string, command: string): void {
  try {
    const nm = path.join(cwd, 'node_modules')
    const key = installKey(cwd, command)
    const tree = treeHash(nm)
    if (!key || !tree) return
    const marker: Marker = { key, tree }
    safeWrite(path.join(nm, MARKER), JSON.stringify(marker))
  } catch { /* no marker: this checkout is just never a donor */ }
}

/** True if `nm` is a node_modules that is still exactly as the install that was marked made it. */
function intact(nm: string, key: string): boolean {
  try {
    const m: Marker = JSON.parse(fs.readFileSync(path.join(nm, MARKER), 'utf8'))
    return m.key === key && !!m.tree && m.tree === treeHash(nm)
  } catch { return false }
}

/** A sibling checkout (same project folder) whose node_modules can be copied for `key`, the most recently used first. */
export function findDonor(cwd: string, key: string): string | undefined {
  const parent = path.dirname(cwd)
  let names: string[]
  try { names = fs.readdirSync(parent) } catch { return undefined }
  const self = path.resolve(cwd)
  const candidates: { dir: string; time: number }[] = []
  for (const name of names) {
    const dir = path.join(parent, name)
    if (path.resolve(dir) === self) continue
    try {
      const nm = path.join(dir, 'node_modules')
      if (fs.statSync(path.join(nm, MARKER)).isFile()) candidates.push({ dir, time: fs.statSync(nm).mtimeMs })
    } catch { /* not a checkout with an install */ }
  }
  candidates.sort((a, b) => b.time - a.time)
  return candidates.find((c) => intact(path.join(c.dir, 'node_modules'), key))?.dir
}

/** Copies in progress, so that quitting can stop them (a copy left running would carry on writing into a folder being deleted). */
const copying = new Set<ChildProcess>()
export function killCopies() {
  for (const c of copying) { try { c.kill() } catch { /* already gone */ } }
  copying.clear()
}

/**
 * Makes a background job (an install or a copy) yield to the app, so that typing and clicking stay responsive while it
 * hammers the CPU and disk. Programs it starts inherit this. Never throws.
 */
export function lowerPriority(child: ChildProcess) {
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* it just runs at normal priority */ }
}

/** Runs a program to completion; true if it exited with a code `ok` accepts. */
export function run(cmd: string, args: string[], ok: (code: number) => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true })
      lowerPriority(child)
      copying.add(child)
      child.on('error', () => { copying.delete(child); resolve(false) })
      child.on('close', (code) => { copying.delete(child); resolve(code !== null && ok(code)) })
    } catch { resolve(false) }
  })
}

/**
 * Copies a folder tree as fast as the system allows, keeping links and times. Robocopy copies several files at once
 * (its exit codes below 8 mean success); on a Mac `cp -c` makes copy-on-write clones on APFS, and on Linux `--reflink`
 * does on filesystems that can.
 */
export async function copyTree(from: string, to: string): Promise<boolean> {
  if (process.platform === 'win32') return run('robocopy', [from, to, '/E', '/MT:6', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], (c) => c < 8)
  fs.mkdirSync(path.dirname(to), { recursive: true })
  const ok = (c: number) => c === 0
  if (process.platform === 'darwin') return (await run('cp', ['-cpR', from, to], ok)) || (safeRm(to), await run('cp', ['-pR', from, to], ok))
  return (await run('cp', ['-a', '--reflink=auto', from, to], ok)) || (safeRm(to), await run('cp', ['-a', from, to], ok))
}

/**
 * Tries to give `cwd` the node_modules that `command` (its install) would make, by copying a donor's. Returns the donor's
 * folder name if it did; otherwise it leaves no node_modules behind and the caller installs as usual. Never throws.
 */
export async function seedFromDonor(cwd: string, command: string, manager: string, frozen: boolean): Promise<string | undefined> {
  try {
    let pkg: any
    try { pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) } catch { return undefined }
    if (seedBlocker(manager, frozen, pkg)) return undefined
    const key = installKey(cwd, command)
    if (!key) return undefined
    const donor = findDonor(cwd, key)
    if (!donor) return undefined
    const dest = path.join(cwd, 'node_modules')
    if (fs.existsSync(dest)) await safeRmAsync(dest)
    const from = path.join(donor, 'node_modules')
    // Both ends are checked once copied: the donor must not have been changed while it was being read.
    if (await copyTree(from, dest) && intact(dest, key) && intact(from, key)) return path.basename(donor)
    await safeRmAsync(dest) // a partial copy must never be mistaken for an install
    return undefined
  } catch {
    try { safeRm(path.join(cwd, 'node_modules')) } catch { /* nothing more to do */ }
    return undefined
  }
}
