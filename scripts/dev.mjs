// `npm run dev`: starts the backend and Vite on ports that belong to this checkout.
// Inside a Tuska task (TUSKA_PORT set) the web port is the task's own port and the backend gets a free one, so two
// clones never fight over 5173/8787. Outside a task the old defaults apply. TUSKA_WEB_PORT/TUSKA_SERVER_PORT win.
import { spawn } from 'node:child_process'
import { freePorts } from './free-ports.mjs'

const task = process.env.TUSKA_PORT
const web = process.env.TUSKA_WEB_PORT ?? task ?? '5173'
const server = process.env.TUSKA_SERVER_PORT ?? (task ? String((await freePorts(1))[0]) : '8787')
const env = { ...process.env, TUSKA_WEB_PORT: web, TUSKA_SERVER_PORT: server }
console.log(`[dev] web http://localhost:${web}  backend http://127.0.0.1:${server}`)
const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const child = spawn(bin, ['concurrently', '-k', '-n', 'server,web', 'tsx watch --clear-screen=false server/dev-server.ts', 'vite'], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 0))
