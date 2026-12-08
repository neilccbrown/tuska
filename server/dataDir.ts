import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

/**
 * Where the browser dev backend keeps its state and checkouts.
 *
 * A dev server started from inside a Tuska task (TUSKA_PORT set) is a second Tuska, usually running while the one that
 * started it is still in use. Both would save the whole of state.json over each other, so it gets a folder of its own,
 * one per checkout. It is outside the checkout so that its own tasks are not nested inside this repository.
 * TUSKA_DATA overrides both.
 */
export function devDataDir(checkout: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (env.TUSKA_DATA) return env.TUSKA_DATA
  if (!env.TUSKA_PORT) return path.join(home, '.tuska-dev')
  const dir = path.resolve(checkout)
  return path.join(home, '.tuska-dev-tasks', `${path.basename(dir)}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`)
}
