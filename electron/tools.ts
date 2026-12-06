import { spawn, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeWrite } from './safeRm'

/** Quotes a path for the platform's shell so it survives spaces and metacharacters. */
export function quotePath(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? `"${p.replace(/"/g, '')}"` : `'${p.replace(/'/g, `'\\''`)}'`
}

/** A configured terminal command with `{path}` replaced by the (quoted) folder. Without `{path}` the command just runs in the folder. */
export function expandTerminalCommand(command: string, dir: string, platform: NodeJS.Platform = process.platform): string {
  return command.replace(/\{path\}/g, () => quotePath(dir, platform))
}

/** Starts a program that outlives the request. Resolves once it has started, rejects if it cannot be started. */
function launch(cmd: string, args: string[], opts: SpawnOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

/** Shows a folder in the system file manager (Finder, Explorer, ...). */
export function openFolder(dir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'darwin') return launch('open', [dir], {})
  if (platform === 'win32') return launch('explorer.exe', [dir], {})
  return launch('xdg-open', [dir], {})
}

/** Opens a file in the system's default program for its type. The caller must have checked the path. */
export function openFile(file: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'darwin') return launch('open', [file], {})
  if (platform === 'win32') return launch('explorer.exe', [file], {})
  return launch('xdg-open', [file], {})
}

/** Opens a terminal in `dir`: the configured command if there is one (run in a shell, in `dir`), else the system's standard terminal. */
export async function openTerminal(dir: string, command?: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const custom = command?.trim()
  if (custom) return launch(expandTerminalCommand(custom, dir, platform), [], { cwd: dir, shell: true, windowsHide: true })
  if (platform === 'darwin') return launch('open', ['-a', 'Terminal', dir], {})
  if (platform === 'win32') return launch('cmd.exe', ['/c', 'start', '', 'cmd.exe'], { cwd: dir })
  const candidates: [string, string[]][] = [
    ['x-terminal-emulator', []],
    ['gnome-terminal', [`--working-directory=${dir}`]],
    ['konsole', ['--workdir', dir]],
    ['xfce4-terminal', [`--working-directory=${dir}`]],
    ['xterm', []],
  ]
  let last: unknown
  for (const [cmd, args] of candidates) {
    try { return await launch(cmd, args, { cwd: dir }) } catch (e) { last = e }
  }
  throw new Error(`No terminal found. Set one under Settings > Tools. (${(last as Error)?.message ?? last})`)
}

/** Opens the system's standard terminal running `bin args`, for something that needs the user's input (signing in). `args` must be plain words. */
export async function runInTerminal(bin: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === 'darwin') {
    // Terminal takes no command line, but runs a .command file it is asked to open. The script removes itself.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuska-terminal-'))
    const script = path.join(dir, 'run.command')
    safeWrite(script, `#!/bin/sh\nrm -- ${quotePath(script, platform)} && rmdir -- ${quotePath(dir, platform)}\n${quotePath(bin, platform)} ${args.join(' ')}\n`, { mode: 0o700 })
    return launch('open', ['-a', 'Terminal', script], {})
  }
  // `call` keeps cmd from stripping the quotes around a path with spaces; /k leaves the window open afterwards.
  if (platform === 'win32') return launch('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', 'call', quotePath(bin, platform), ...args], { env, windowsVerbatimArguments: true })
  const candidates: [string, string][] = [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']]
  let last: unknown
  for (const [cmd, flag] of candidates) {
    try { return await launch(cmd, [flag, bin, ...args], { env }) } catch (e) { last = e }
  }
  throw new Error(`No terminal found. (${(last as Error)?.message ?? last})`)
}
