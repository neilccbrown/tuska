import fs from 'node:fs'
import path from 'node:path'
import { safeWrite } from './safeRm'

const REPO = 'neilccbrown/tuska'
const DAY_MS = 24 * 60 * 60 * 1000

export interface UpdateInfo {
  /** The newest release's version (no leading "v"). */
  version: string
  /** The page to download it from. */
  url: string
}

/** Parses 2026.1204.1 or 2026.1204.1-rc.2 (a leading "v" is allowed). Returns undefined for anything else. */
function parse(v: string): { nums: number[]; rc?: number } | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(v.trim())
  if (!m) return undefined
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], rc: m[4] === undefined ? undefined : Number(m[4]) }
}

/** True if `latest` is a newer version than `current`. A release is newer than its own candidates. */
export function isNewer(latest: string, current: string): boolean {
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i]
  if (a.rc === undefined) return b.rc !== undefined
  return b.rc !== undefined && a.rc > b.rc
}

interface Cache { checkedAt: number; latest?: string }

function readCache(file: string): Cache | undefined {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof c?.checkedAt === 'number') return { checkedAt: c.checkedAt, latest: typeof c.latest === 'string' ? c.latest : undefined }
  } catch { /* none yet */ }
  return undefined
}

async function fetchLatest(): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'tuska' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`)
  const body: any = await res.json()
  return String(body.tag_name ?? '')
}

/**
 * The newer release, if there is one. Asks GitHub at most once a day (the answer is kept in `cacheFile`); a failed
 * check is not recorded, so it is retried on the next call. With `force` (used on launch) the cache is skipped, so a
 * release made since the last check shows up straight away; it is still the fallback if the request fails. Never throws.
 */
export async function checkForUpdate(cacheFile: string, current: string, now = Date.now(), fetchTag: () => Promise<string> = fetchLatest, force = false): Promise<UpdateInfo | null> {
  let cache = readCache(cacheFile)
  if (force || !cache || now - cache.checkedAt >= DAY_MS || cache.checkedAt > now) {
    try {
      cache = { checkedAt: now, latest: await fetchTag() }
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
      safeWrite(cacheFile, JSON.stringify(cache), { encoding: 'utf8' })
    } catch { return cache?.latest && isNewer(cache.latest, current) ? info(cache.latest) : null }
  }
  return cache.latest && isNewer(cache.latest, current) ? info(cache.latest) : null
}

function info(tag: string): UpdateInfo {
  return { version: tag.replace(/^v/, ''), url: `https://github.com/${REPO}/releases/tag/${tag}` }
}
