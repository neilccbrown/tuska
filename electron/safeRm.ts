import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The only place the app may delete files. Every deletion goes through `safeRm`, which refuses anything that is not
 * strictly inside the app's own data folder or the system temp folder. Resolves symlinks first, so a link inside an
 * allowed folder cannot be used to reach outside it.
 */
const roots = new Set<string>([
  path.resolve(process.env.TUSKA_DATA ?? path.join(os.homedir(), '.tuska-dev')),
  path.resolve(os.tmpdir()),
])

/** Adds a folder the app owns (e.g. Electron's userData) to the places deletion is allowed. */
export function allowDeleteRoot(dir: string): void {
  roots.add(path.resolve(dir))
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
  for (const root of roots) {
    const r = realish(root)
    if (r === path.parse(r).root || r === os.homedir()) continue // never trust a root that is the whole disk or home
    if (judged.startsWith(r + path.sep)) return true // strictly inside: never the root itself
  }
  return false
}

/** Deletes `target` (recursively, ignoring a missing one) after checking it is inside an allowed folder. Throws otherwise. */
export function safeRm(target: string, opts: { recursive?: boolean; force?: boolean } = { recursive: true, force: true }): void {
  if (typeof target !== 'string' || !target || !path.isAbsolute(target)) throw new Error(`Refusing to delete a non-absolute path: ${String(target)}`)
  if (!isSafe(target)) throw new Error(`Refusing to delete outside Tuska's own folders: ${target}`)
  fs.rmSync(target, opts)
}
