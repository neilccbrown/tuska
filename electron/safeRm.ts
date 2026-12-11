import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

/**
 * The only place the app may delete files. Every deletion goes through `safeRm`, which refuses anything that is not
 * strictly inside the app's own data folder or the system temp folder. Resolves symlinks first, so a link inside an
 * allowed folder cannot be used to reach outside it.
 */
const roots = new Set<string>([path.resolve(os.tmpdir())])
// Inside a Tuska task, ~/.tuska-dev belongs to the Tuska that started the task, so it is not ours to delete from.
// (The dev backend's own folder there is allowed by setAuditLog.)
const dataDir = process.env.TUSKA_DATA || (process.env.TUSKA_PORT ? undefined : path.join(os.homedir(), '.tuska-dev'))
if (dataDir) roots.add(path.resolve(dataDir))

/** Adds a folder the app owns (e.g. Electron's userData) to the places deletion is allowed. */
export function allowDeleteRoot(dir: string): void {
  roots.add(path.resolve(dir))
}

const files = new Set<string>()

/** Allows exactly one file outside the roots (e.g. the restart file the supervisor names), and nothing else near it. */
export function allowFile(file: string): void {
  files.add(realish(file))
}

/** Resolves symlinks in the deepest part of `p` that exists, so not-yet-existing targets can still be judged. */
function realish(p: string): string {
  const resolved = path.resolve(p)
  try { return fs.realpathSync(resolved) } catch { /* fall through */ }
  const parent = path.dirname(resolved)
  return parent === resolved ? resolved : path.join(realish(parent), path.basename(resolved))
}

function isSafe(target: string): boolean {
  const real = realish(target)
  // A symlink as the final component is removed itself (not followed), so judge where the link lives, not where it points.
  const judged = (() => { try { return fs.lstatSync(target).isSymbolicLink() ? path.join(realish(path.dirname(target)), path.basename(target)) : real } catch { return real } })()
  if (files.has(judged)) return true
  for (const root of roots) {
    const r = realish(root)
    if (r === path.parse(r).root || r === os.homedir()) continue // never trust a root that is the whole disk or home
    if (judged.startsWith(r + path.sep)) return true // strictly inside: never the root itself
  }
  return false
}

let auditFile: string | undefined

/** Where to record every guarded delete, write and refusal (one line each). Unset means no log, which keeps tests quiet. */
export function setAuditLog(file: string): void {
  auditFile = path.resolve(file)
  roots.add(path.dirname(auditFile))
}

function audit(action: string, target: string, outcome: 'ok' | 'refused'): void {
  if (!auditFile) return
  try {
    fs.mkdirSync(path.dirname(auditFile), { recursive: true })
    if (fs.existsSync(auditFile) && fs.statSync(auditFile).size > 1024 * 1024) fs.renameSync(auditFile, `${auditFile}.1`)
    fs.appendFileSync(auditFile, `${new Date().toISOString()} ${outcome} ${action} ${target}\n`)
  } catch { /* the log must never break the operation it describes */ }
}

function guard(action: string, target: unknown): string {
  if (typeof target !== 'string' || !target || !path.isAbsolute(target)) {
    audit(action, String(target), 'refused')
    throw new Error(`Refusing to ${action} a non-absolute path: ${String(target)}`)
  }
  if (!isSafe(target)) {
    audit(action, target, 'refused')
    throw new Error(`Refusing to ${action} outside Tuska's own folders: ${target}`)
  }
  return target
}

/** Makes everything under `target` writable by its owner. Links (and Windows junctions) are left alone, never followed. */
function makeWritable(target: string): void {
  let stat: fs.Stats
  try { stat = fs.lstatSync(target) } catch { return }
  if (stat.isSymbolicLink()) return
  try { fs.chmodSync(target, stat.mode | 0o200) } catch { /* not ours to change: the delete will say so */ }
  if (stat.isDirectory()) for (const name of fs.readdirSync(target)) makeWritable(path.join(target, name))
}

/** Deletes `target` (recursively, ignoring a missing one) after checking it is inside an allowed folder. Throws otherwise. */
export function safeRm(target: string, opts: { recursive?: boolean; force?: boolean } = { recursive: true, force: true }): void {
  guard('delete', target)
  // Electron's fs treats any *.asar as an archive: it opens (and keeps open) the file, then refuses to delete it with
  // EPERM. A checkout's node_modules/electron holds one (default_app.asar), so delete them as the plain files they are.
  const noAsar = (process as NodeJS.Process & { noAsar?: boolean }).noAsar
  ;(process as NodeJS.Process & { noAsar?: boolean }).noAsar = true
  try {
    try {
      fs.rmSync(target, opts)
    } catch {
      // Git's object files are read-only, and on Windows the rmSync in Electron's Node (unlike plain Node's) will not
      // delete those. Elsewhere it is a read-only folder that stops it.
      makeWritable(target)
      fs.rmSync(target, opts)
    }
  } finally {
    ;(process as NodeJS.Process & { noAsar?: boolean }).noAsar = noAsar
  }
  audit('delete', target, 'ok')
}

/**
 * Like safeRm, but the work happens in another process, so a big folder (a checkout with its node_modules is tens of
 * thousands of files) does not freeze the app while it goes. Falls back to safeRm if the program fails.
 */
export async function safeRmAsync(target: string): Promise<void> {
  guard('delete', target)
  if (!fs.existsSync(target)) return
  const win = process.platform === 'win32'
  const ok = await new Promise<boolean>((resolve) => {
    try {
      const child = win
        ? spawn('cmd.exe', ['/d', '/s', '/c', `rd /s /q "${target}"`], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
        : spawn('rm', ['-rf', '--', target], { stdio: 'ignore' })
      child.on('error', () => resolve(false))
      child.on('close', (code) => resolve(code === 0))
    } catch { resolve(false) }
  })
  if (ok && !fs.existsSync(target)) { audit('delete', target, 'ok'); return }
  safeRm(target)
}

/** Writes a file (replacing it) after the same check. Checkout files are inside the data folder, so they pass. */
export function safeWrite(target: string, data: string | Uint8Array, opts?: fs.WriteFileOptions): void {
  guard('write', target)
  fs.writeFileSync(target, data, opts)
}

/** Appends to a file after the same check. */
export function safeAppend(target: string, data: string): void {
  guard('write', target)
  fs.appendFileSync(target, data)
}

/** Renames after checking both ends: a rename overwrites its destination, so it can destroy a file like a delete does. */
export function safeRename(from: string, to: string): void {
  guard('rename', from)
  guard('rename', to)
  fs.renameSync(from, to)
  audit('rename', `${from} -> ${to}`, 'ok')
}
