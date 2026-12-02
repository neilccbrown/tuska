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

/** Finds an executable by name. */
export function resolveBinary(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  for (const d of searchDirs()) {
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
