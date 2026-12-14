import { spawn } from 'node:child_process'

/**
 * Starts a program that never ends, through a shell, as an agent's command tool does, and has it write its process id to
 * `pidFile`. When asked to stop the fake stops it too, as the real CLIs do for their commands. Windows gives no such
 * chance: a killed program is simply gone. Returns a function that stops it, for a fake that is asked to rather than killed.
 */
export function startCommand(pidFile) {
  const code = "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)"
  const child = spawn(`"${process.execPath}" -e "${code}" "${pidFile}"`, { shell: true, stdio: 'ignore', detached: process.platform !== 'win32' })
  const stop = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone, or Windows */ } }
  process.on('SIGTERM', () => {
    stop()
    process.exit(143)
  })
  return stop
}
