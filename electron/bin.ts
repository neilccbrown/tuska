import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Folders searched for tools. A GUI-launched Electron app often lacks the shell's PATH, so common install dirs are added. */
function searchDirs(): string[] {
  return [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(os.homedir(), '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter(Boolean)
}

/** `current` with the usual install folders added at the end, so what it already finds still wins. */
export function withToolDirs(current = ''): string {
  return [...new Set([...current.split(path.delimiter), ...searchDirs()].filter(Boolean))].join(path.delimiter)
}

/** The desktop app's `Claude.exe` alias in WindowsApps answers to `claude` too, but opens the app, not the CLI. */
const isDesktopAlias = (name: string, dir: string) =>
  process.platform === 'win32' && name === 'claude' && /[\\/]Microsoft[\\/]WindowsApps[\\/]*$/i.test(dir)

/** Finds an executable by name. */
export function resolveBinary(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const d of searchDirs()) {
    if (isDesktopAlias(name, d)) continue
    for (const ext of exts) {
      const p = path.join(d, name + ext)
      if (fs.existsSync(p)) return p
    }
  }
}

/**
 * The program or script that a Windows .cmd launcher, as written by npm, pnpm or yarn, goes on to run: the quoted path,
 * relative to the launcher's own folder, that is handed all the arguments. undefined for anything else.
 */
export function shimTarget(bin: string): string | undefined {
  if (!/\.(cmd|bat)$/i.test(bin)) return
  let text: string
  try { text = fs.readFileSync(bin, 'utf8') } catch { return }
  const found = /"%(?:~dp0|dp0%)\\?([^"%]+)"[ \t]+%\*/.exec(text)
  return found ? path.join(path.dirname(bin), ...found[1].split('\\')) : undefined
}

/**
 * What to spawn to run `bin` with `args`. Node will not start a .cmd file without a shell, and cmd.exe cannot pass on an
 * argument of several lines (the agents' system prompt), so the launcher is skipped and what it wraps is started instead.
 */
export function command(bin: string, args: string[]): [string, string[]] {
  // A bare script (the tests' stand-in agents) is not something Windows can start by itself: run it with node.
  if (process.platform === 'win32' && /\.(mjs|cjs|js)$/i.test(bin)) return [process.execPath.endsWith('electron.exe') ? resolveBinary('node') ?? 'node' : process.execPath, [bin, ...args]]
  if (!/\.(cmd|bat)$/i.test(bin) || !fs.existsSync(bin)) return [bin, args]
  const target = shimTarget(bin)
  if (!target) throw new Error(`Tuska cannot start ${bin}, a batch file it does not recognise. Point the setting for this agent's path at the program the file runs.`)
  if (/\.exe$/i.test(target)) return [target, args]
  // A script: run it with the node beside the launcher if there is one (as the launcher would), else the one on the PATH.
  const beside = path.join(path.dirname(bin), 'node.exe')
  return [fs.existsSync(beside) ? beside : resolveBinary('node') ?? 'node', [target, ...args]]
}

/** A PATH that includes the folder holding `binary` (so scripts it launches, like `node`, are found too). */
export function pathWith(binary: string, env: NodeJS.ProcessEnv = process.env): string {
  const dirs = [path.dirname(binary), ...searchDirs(), ...(env.PATH ?? '').split(path.delimiter)]
  return [...new Set(dirs)].join(path.delimiter)
}

const subDirs = (dir: string): string[] => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) } catch { return [] }
}

/**
 * The copy of Claude Code that the Claude desktop app downloads for its own use, for people with no `claude` command.
 * Its location is not a documented interface, so this is only a last resort. Newest version wins.
 */
export function desktopClaude(platform = process.platform, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dataDirs: string[] = []
  if (platform === 'darwin') dataDirs.push(path.join(home, 'Library/Application Support/Claude'))
  if (platform === 'win32') {
    dataDirs.push(path.join(env.APPDATA || path.join(home, 'AppData/Roaming'), 'Claude'))
    // The Store (MSIX) build has its AppData redirected into its package folder.
    const packages = path.join(env.LOCALAPPDATA || path.join(home, 'AppData/Local'), 'Packages')
    for (const p of subDirs(packages)) if (p.startsWith('Claude_')) dataDirs.push(path.join(packages, p, 'LocalCache/Roaming/Claude'))
  }
  const exe = platform === 'win32' ? 'claude.exe' : 'claude.app/Contents/MacOS/claude'
  const versions = dataDirs
    .flatMap((d) => subDirs(path.join(d, 'claude-code')).map((version) => ({ version, dir: path.join(d, 'claude-code', version) })))
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
  for (const { dir } of versions) {
    // The executable is either directly in the version folder or one build-id folder down.
    for (const d of [dir, ...subDirs(dir).map((s) => path.join(dir, s))]) {
      const p = path.join(d, exe)
      if (fs.existsSync(p)) return p
    }
  }
}
