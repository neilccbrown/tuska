import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { buildEnv } from './env'

/**
 * "Dogfood" mode: Tuska running from its own checkout, able to update and restart itself. `npm run dogfood` starts it
 * under scripts/dev.mjs, which restarts the whole dev stack whenever the file named by TUSKA_RESTART_FILE is touched.
 */
export interface DogfoodResult {
  before: string
  after: string
  /** True if the pull brought in new commits. */
  updated: boolean
  /** True if dependencies were reinstalled because package.json or the lockfile changed. */
  installed: boolean
  /** What git printed. */
  output: string
}

const DEPENDENCY_FILES = new Set(['package.json', 'package-lock.json'])

function run(cwd: string, cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, env: buildEnv('git'), shell: process.platform === 'win32' && cmd === 'npm', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')} failed: ${(stderr || stdout || err.message).trim()}`))
      else resolve(`${stdout}${stderr}`.trim())
    })
  })
}

/** Fast-forwards the checkout to its upstream, then reinstalls dependencies if they changed. Never merges or discards work. */
export async function updateSelf(repoDir: string): Promise<DogfoodResult> {
  const before = (await run(repoDir, 'git', ['rev-parse', 'HEAD'])).trim()
  const output = await run(repoDir, 'git', ['pull', '--ff-only'])
  const after = (await run(repoDir, 'git', ['rev-parse', 'HEAD'])).trim()
  const updated = before !== after
  let installed = false
  if (updated) {
    const changed = (await run(repoDir, 'git', ['diff', '--name-only', before, after])).split('\n')
    if (changed.some((f) => DEPENDENCY_FILES.has(f.trim()))) {
      await run(repoDir, 'npm', ['ci', '--no-audit', '--no-fund'])
      installed = true
    }
  }
  return { before, after, updated, installed, output }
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

/** Asks the supervisor (scripts/dev.mjs) to restart everything. Throws if this server isn't running under one. */
export function requestRestart(restartFile: string | undefined) {
  if (!restartFile) throw new Error('Not running under a supervisor: start it with `npm run dogfood` to enable restarts.')
  fs.writeFileSync(restartFile, String(Date.now()))
}
