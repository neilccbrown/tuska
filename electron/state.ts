import fs from 'node:fs'
import path from 'node:path'
import { safeRename, safeWrite } from './safeRm'

/** Returns the saved state text, or null if none. A corrupt file is moved aside, not deleted. */
export function loadState(file: string): string | null {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    // Valid JSON is not enough: `null`, a list or a string would load as a state with nothing in it, and blank the interface.
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not a state object')
    return text
  } catch {
    safeRename(file, `${file}.corrupt-${Date.now()}`)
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
  safeWrite(tmp, text, { encoding: 'utf8', mode: 0o600 })
  fs.chmodSync(tmp, 0o600) // the mode above only applies to a newly created file, and a leftover .tmp may be looser
  safeRename(tmp, file)
}
