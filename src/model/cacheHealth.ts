import type { CacheAnomaly } from '../platform/types'

/** How far back notes count. */
const RECENT_MS = 7 * 24 * 60 * 60_000
/** A miss can have causes we cannot see (a changed list of tools, say), so it takes this many to say something is wrong. */
const MISSES = 3

/**
 * Whether the notes on the prompt cache add up to "our idea of when it expires is probably wrong", and why. Only recent
 * ones count, and only those since the warning was last dismissed (`since`).
 */
export function cacheSuspicion(notes: CacheAnomaly[], now: number, since = 0): string | undefined {
  const recent = notes.filter((n) => {
    const at = Date.parse(n.at)
    return at > since && now - at < RECENT_MS
  })
  const unknown = recent.filter((n) => n.kind === 'unknown-lifetime')
  if (unknown.length) {
    const fields = [...new Set(unknown.flatMap((n) => n.fields ?? []))].join(', ')
    return `Claude Code reported a cache lifetime in a form Tuska does not know${fields ? ` (${fields})` : ''}.`
  }
  const misses = recent.filter((n) => n.kind === 'early-miss').length
  return misses >= MISSES ? `${misses} replies in the last 7 days missed the cache before it should have expired.` : undefined
}
