import { spawn, type SpawnOptions } from 'node:child_process'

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
