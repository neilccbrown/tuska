// `npm run dev`: starts the backend and Vite on ports that belong to this checkout.
// Inside a Tuska task (TUSKA_PORT set) the web port is the task's own port and the backend gets a free one, so two
// clones never fight over 5173/8787. Outside a task the old defaults apply. TUSKA_WEB_PORT/TUSKA_SERVER_PORT win.
//
// `npm run dogfood` (--dogfood): the same, plus the app can update and restart itself. This script then acts as the
// supervisor: when the backend touches TUSKA_RESTART_FILE it stops the whole stack and starts it again.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { freePorts } from './free-ports.mjs'

const dogfood = process.argv.includes('--dogfood') || process.env.TUSKA_DOGFOOD === '1'
const task = process.env.TUSKA_PORT
const web = process.env.TUSKA_WEB_PORT ?? task ?? '5173'
const server = process.env.TUSKA_SERVER_PORT ?? (task ? String((await freePorts(1))[0]) : '8787')
const restartFile = path.join(os.tmpdir(), `tuska-restart-${process.pid}`)
const env = { ...process.env, TUSKA_WEB_PORT: web, TUSKA_SERVER_PORT: server, ...(dogfood ? { TUSKA_DOGFOOD: '1', TUSKA_RESTART_FILE: restartFile } : {}) }
console.log(`[dev] web http://localhost:${web}${process.env.TUSKA_HOST || process.env.TUSKA_REMOTE === '1' ? `  (remote mode, listening on ${process.env.TUSKA_HOST ?? '127.0.0.1'})` : ''}  backend http://127.0.0.1:${server}${dogfood ? '  (dogfood: the app can update and restart itself)' : ''}`)
const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx'

let child
let restarting = false
let installFirst = false
let stopping = false

function start() {
  fs.rmSync(restartFile, { force: true })
  // Its own process group on POSIX, so the whole tree (concurrently, tsx, vite, the backend) can be stopped together.
  // Through cmd.exe (Windows) the arguments are only joined with spaces, so a command made of several words needs its own quotes.
  const quote = (s) => (process.platform === 'win32' && /\s/.test(s) ? `"${s}"` : s)
  child = spawn(bin, ['concurrently', '-k', '-n', 'server,web', quote('tsx watch --clear-screen=false server/dev-server.ts'), process.env.TUSKA_VITE_BYPASS_LOCK === '1' ? quote('vite --bypass-lock') : 'vite'], {
    stdio: 'inherit', env, detached: dogfood && process.platform !== 'win32', shell: process.platform === 'win32',
  })
  const me = child
  child.on('exit', (code) => {
    if (me !== child) return
    if (restarting) {
      restarting = false
      // The whole stack is down now, so nothing is reading node_modules while npm ci rebuilds it.
      if (installFirst) { installFirst = false; reinstall() }
      console.log('[dev] restarting'); start()
    } else process.exit(code ?? 0)
  })
}

function reinstall() {
  console.log('[dev] dependencies changed: running npm ci with the app stopped')
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) console.error(`[dev] npm ci failed (${r.status ?? r.error?.message}); restarting anyway`)
}

function killTree(c) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/t', '/f'])
    else process.kill(-c.pid, 'SIGTERM')
  } catch { /* already gone */ }
}

function readMarker() {
  try { return fs.readFileSync(restartFile, 'utf8').trim() } catch { return '' }
}

start()

if (dogfood) {
  fs.watchFile(restartFile, { interval: 500 }, (cur) => {
    if (cur.mtimeMs === 0 || restarting || stopping) return // the file is gone or unchanged
    restarting = true
    installFirst = readMarker() === 'install'
    console.log('[dev] restart requested')
    killTree(child)
  })
  // The child is in its own process group, so Ctrl-C no longer reaches it by itself.
  const stop = () => { stopping = true; fs.rmSync(restartFile, { force: true }); killTree(child); setTimeout(() => process.exit(0), 300) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
