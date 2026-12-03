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

/**
 * Atomic write (temp file + rename) so a crash mid-write can't leave a truncated state file.
 * The state holds prompts, transcripts and the user's instructions, so it is private to the user (0600; a new
 * directory is 0700). Windows ignores these modes.
 */
export function saveState(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
  fs.chmodSync(tmp, 0o600) // the mode above only applies to a newly created file, and a leftover .tmp may be looser
  fs.renameSync(tmp, file)
}
