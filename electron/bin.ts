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

/** The desktop app's `Claude.exe` alias in WindowsApps answers to `claude` too, but opens the app, not the CLI. */
const isDesktopAlias = (name: string, dir: string) =>
  process.platform === 'win32' && name === 'claude' && /[\\/]Microsoft[\\/]WindowsApps[\\/]*$/i.test(dir)

/** Finds an executable by name. */
export function resolveBinary(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const d of searchDirs()) {
    if (isDesktopAlias(name, d)) continue
    for (const ext of exts) {
      const p = path.join(d, name + ext)
      if (fs.existsSync(p)) return p
    }
  }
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
