import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { safeWrite } from './safeRm'

/**
 * A project's own setup script: `.tuska/setup.sh` (macOS, Linux) or `.tuska/setup.bat` (Windows), run in a new checkout
 * instead of the default dependency install. It is what lets a project that is not an npm one (an Unreal Engine game, say)
 * build and warm its checkout ahead of the first task, in the new-task pool, and it may do `npm ci` itself.
 *
 * A script only runs for a project the user has trusted (the wizard's "Trust this project" box). It is told where the
 * checkout is, whether this is a pooled checkout or a task's, and which other checkouts of the project were set up by the
 * same script (its donors), so it can copy what is expensive to make from one of them. Whether a copy is valid is for the
 * script to judge: only it knows what its build produces.
 */

/** The folder in a repository for Tuska's own scripts and settings. */
export const TUSKA_DIR = '.tuska'
/** Kept inside .git, so it is private to the checkout and can never be committed. */
const MARKER = 'tuska-setup.json'

/** The setup script for this platform, if the checkout has one. A link is not followed: only a real file counts. */
export function setupScriptFor(cwd: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const file = path.join(cwd, TUSKA_DIR, platform === 'win32' ? 'setup.bat' : 'setup.sh')
  try { return fs.lstatSync(file).isFile() ? file : undefined } catch { return undefined }
}

/** Identifies the script's contents, so a donor is only offered if the very same script made it. */
export function scriptHash(file: string): string | undefined {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } catch { return undefined }
}

interface Marker { script: string; time: number }

const markerPath = (dir: string) => path.join(dir, '.git', MARKER)

/** After a successful run: records which script set this checkout up, so that a later checkout can use it as a donor. Never throws. */
export function markSetupDone(cwd: string, script: string): void {
  try {
    const m: Marker = { script, time: Date.now() }
    safeWrite(markerPath(cwd), JSON.stringify(m))
  } catch { /* no marker: this checkout is just never a donor */ }
}

/** Sibling checkouts (same project folder) that the script with this hash set up successfully, the latest first. */
export function findSetupDonors(cwd: string, script: string): string[] {
  const parent = path.dirname(cwd)
  let names: string[]
  try { names = fs.readdirSync(parent) } catch { return [] }
  const self = path.resolve(cwd)
  const found: { dir: string; time: number }[] = []
  for (const name of names) {
    const dir = path.join(parent, name)
    if (path.resolve(dir) === self) continue
    try {
      const m: Marker = JSON.parse(fs.readFileSync(markerPath(dir), 'utf8'))
      if (m.script === script && Number.isFinite(m.time)) found.push({ dir, time: m.time })
    } catch { /* not a checkout that was set up by a script */ }
  }
  return found.sort((a, b) => b.time - a.time).map((f) => f.dir)
}
