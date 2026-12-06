import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { buildEnv } from './env'
import { safeWrite } from './safeRm'

/**
 * "Dogfood" mode: Tuska running from its own checkout, able to update and restart itself. `npm run dogfood` starts it
 * under scripts/dev.mjs, which restarts the whole dev stack whenever the file named by TUSKA_RESTART_FILE is touched.
 */
export interface DogfoodResult {
  before: string
  after: string
  /** True if the pull brought in new commits. */
  updated: boolean
  /**
   * True if package.json or the lockfile changed, so dependencies must be reinstalled. We never do that here: `npm ci`
   * rebuilds node_modules while this very server (and tsx/Vite) are running from it, so they would crash on half-written
   * packages. The supervisor (scripts/dev.mjs) runs it while the stack is stopped, when asked via requestRestart.
   */
  needsInstall: boolean
  /** What git printed. */
  output: string
}

/** What the restart file contains when dependencies must be reinstalled before the restart. scripts/dev.mjs reads it. */
export const INSTALL_MARKER = 'install'

const DEPENDENCY_FILES = new Set(['package.json', 'package-lock.json'])

function run(cwd: string, cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, env: buildEnv('git'), shell: process.platform === 'win32' && cmd === 'npm', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')} failed: ${(stderr || stdout || err.message).trim()}`))
      else resolve(`${stdout}${stderr}`.trim())
    })
  })
}

/** Fast-forwards the checkout to its upstream and reports whether dependencies changed. Never merges or discards work. */
export async function updateSelf(repoDir: string): Promise<DogfoodResult> {
  const before = (await run(repoDir, 'git', ['rev-parse', 'HEAD'])).trim()
  const output = await run(repoDir, 'git', ['pull', '--ff-only'])
  const after = (await run(repoDir, 'git', ['rev-parse', 'HEAD'])).trim()
  const updated = before !== after
  let needsInstall = false
  if (updated) {
    const changed = (await run(repoDir, 'git', ['diff', '--name-only', before, after])).split('\n')
    needsInstall = changed.some((f) => DEPENDENCY_FILES.has(f.trim()))
  }
  return { before, after, updated, needsInstall, output }
}

export interface DogfoodStatus {
  /** When the checked-out commit was made (ISO 8601). */
  updatedAt: string
  /** Commits the upstream has that this checkout doesn't, or null if there is no upstream to compare with. */
  behind: number | null
}

/** Fetches the upstream (best effort, so an offline machine still gets a last-known answer) and reports how far behind we are. */
export async function selfStatus(repoDir: string): Promise<DogfoodStatus> {
  await run(repoDir, 'git', ['fetch', '--quiet']).catch(() => undefined)
  const updatedAt = (await run(repoDir, 'git', ['log', '-1', '--format=%cI', 'HEAD'])).trim()
  const behind = await run(repoDir, 'git', ['rev-list', '--count', 'HEAD..@{upstream}']).then((n) => Number(n), () => null)
  return { updatedAt, behind }
}

/**
 * Asks the supervisor (scripts/dev.mjs) to restart everything, first running `npm ci` if `install` is set (with the
 * stack stopped). Throws if this server isn't running under one.
 */
export function requestRestart(restartFile: string | undefined, install = false) {
  if (!restartFile) throw new Error('Not running under a supervisor: start it with `npm run dogfood` to enable restarts.')
  safeWrite(restartFile, install ? INSTALL_MARKER : String(Date.now()))
}
