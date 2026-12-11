/**
 * Small per-browser (or per-app-profile) UI preferences, kept in `localStorage`: widths, fold state, theme and the like.
 * Losing one costs the user a click, so storage that is missing or full is never an error: reads give `undefined`
 * and writes are dropped, and the value is kept for the session only. Project and task data is different: it is saved
 * by the host through `Platform.saveState` (see docs/architecture.md, "Persistence"), not here.
 *
 * Keys all start with `tuska.`.
 */

/** The stored text, or `undefined` if there is none or storage is unavailable. */
export function readPref(key: string): string | undefined {
  try { return localStorage.getItem(key) ?? undefined } catch { return undefined }
}

export function writePref(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* not remembered beyond this session */ }
}

/** A stored yes/no (written as "true" or "false"); `fallback` if there is none or it is anything else. */
export function readBoolPref(key: string, fallback: boolean): boolean {
  const v = readPref(key)
  return v === 'true' ? true : v === 'false' ? false : fallback
}

export function writeBoolPref(key: string, value: boolean): void {
  writePref(key, String(value))
}

/** Forgets a stored value. */
export function removePref(key: string): void {
  try { localStorage.removeItem(key) } catch { /* nothing to remove */ }
}

/** The stored JSON value, or `undefined` if there is none or it does not parse. Callers still validate its shape. */
export function readJsonPref(key: string): unknown {
  const raw = readPref(key)
  if (raw === undefined) return undefined
  try { return JSON.parse(raw) } catch { return undefined }
}

export function writeJsonPref(key: string, value: unknown): void {
  writePref(key, JSON.stringify(value))
}

/** A list of strings stored as JSON; anything else stored there reads as an empty list. */
export function readStringSetPref(key: string): Set<string> {
  const v = readJsonPref(key)
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
}
