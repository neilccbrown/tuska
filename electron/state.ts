import fs from 'node:fs'
import path from 'node:path'

/** Returns the saved state text, or null if none. A corrupt file is moved aside, not deleted. */
export function loadState(file: string): string | null {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    JSON.parse(text)
    return text
  } catch {
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`)
    return null
  }
}

/** Atomic write (temp file + rename) so a crash mid-write can't leave a truncated state file. */
export function saveState(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}
