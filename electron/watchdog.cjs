'use strict'
/**
 * Stops what the app started if the app itself is killed outright (the task manager, the out-of-memory killer, a crash),
 * when it gets no chance to clean up after itself. One of these is started beside each agent, dev server or run command:
 *
 *   node watchdog.cjs <app pid> <pid to stop>...
 *
 * It does nothing but watch. When the app has gone it kills the programs (and, on POSIX, their process groups, which
 * dev servers and run commands have), and it ends as soon as they are all gone, so it never outlives its work.
 */
const { spawnSync } = require('node:child_process')

const [appPid, ...targets] = process.argv.slice(2).map(Number)
if (!Number.isInteger(appPid) || appPid <= 0 || targets.length === 0 || targets.some((p) => !Number.isInteger(p) || p <= 1)) process.exit(0)

const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

function killTarget(pid) {
  if (process.platform === 'win32') { spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }); return }
  try { process.kill(-pid, 'SIGKILL') } catch { /* not a group leader */ }
  try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
}

setInterval(() => {
  if (!targets.some(alive)) process.exit(0) // nothing left to watch over
  if (alive(appPid)) return
  for (const pid of targets) if (alive(pid)) killTarget(pid)
  process.exit(0)
}, 500)
