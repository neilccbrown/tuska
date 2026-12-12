import type { CacheEvent } from '../../electron/agentEvents'
import type { CacheAnomaly } from '../platform/types'
import type { Task } from './types'

/** The share of the cache's lifetime at which the warning appears, and at which it is at its height. */
const SHOW_FROM = 0.5
/** Short of the whole lifetime, as the time the cache was used is only known roughly and a reply takes a while to send. */
const FULL_AT = 0.95

/**
 * How urgent it is to send another prompt before the conversation's cache expires: `fraction` rises from 0 (half the
 * lifetime gone) to 1 (nearly all of it), and `minutes` is what is left until then. Nothing before that. Once the whole
 * lifetime has gone it stays at 1, marked `expired`.
 */
export function cacheWarning(cache: Task['promptCache'], now: number): { fraction: number; minutes: number; expired: boolean } | undefined {
  if (!cache) return undefined
  const used = (now - cache.at) / cache.lifetimeMs
  if (!(used > SHOW_FROM)) return undefined
  return {
    fraction: Math.min(1, (used - SHOW_FROM) / (FULL_AT - SHOW_FROM)),
    minutes: Math.max(0, Math.floor((FULL_AT - used) * cache.lifetimeMs / 60_000)),
    expired: used >= 1,
  }
}

/**
 * Whether a reply shows our idea of the cache to be wrong: a lifetime given in a form we do not know, or far less read
 * than was cached although it should not have expired. Changes of model or effort and compaction are known to do that,
 * so are left out; other things can too (a changed list of tools, say), so one case proves little. Call this before the
 * event is applied to the task.
 */
export function cacheAnomaly(task: Pick<Task, 'promptCache' | 'runEffort' | 'sessionId'>, ev: CacheEvent, now: number): CacheAnomaly | undefined {
  const before = task.promptCache
  if (before?.messageId === ev.messageId) return undefined // a later piece of a reply already looked at
  const seen = { at: new Date(now).toISOString(), sessionId: task.sessionId, model: ev.model, readTokens: ev.read, writtenTokens: ev.written }
  if (ev.unknownFields) return { ...seen, kind: 'unknown-lifetime', fields: ev.unknownFields }
  if (!before?.size || before.model !== ev.model || before.effort !== task.runEffort) return undefined
  const used = (now - before.at) / before.lifetimeMs
  if (!(used < FULL_AT) || ev.read >= before.size / 2) return undefined
  return { ...seen, kind: 'early-miss', expectedTokens: before.size, minutesSinceUse: Math.round((now - before.at) / 6000) / 10, lifetimeMinutes: before.lifetimeMs / 60_000 }
}
