import { taskLabel } from './taskLabel'
import type { ChatMessage, Project } from './types'

/** Shortest query that searches at all (one letter would match nearly everything). */
export const MIN_SEARCH_LENGTH = 2
/** Matches listed per task; the rest are only counted. */
export const MAX_HITS_PER_TASK = 20
const SNIPPET_BEFORE = 30
const SNIPPET_LENGTH = 100

/** A piece of a snippet, `match` when it is the text that was searched for. */
export interface Segment { text: string; match: boolean }
/** Which conversation of a task a hit is in: the task's own, its current Engage conversation, or a finished Engage one. */
export type HitSource = 'task' | 'engage' | 'past'
export interface Hit {
  source: HitSource
  /** Index into that conversation's messages. */
  index: number
  kind: ChatMessage['kind']
  segments: Segment[]
}
export interface TaskResult {
  taskId: string
  label: string
  archived: boolean
  /** The task's name matched. */
  titleMatch: boolean
  hits: Hit[]
  /** All matching messages, including those beyond MAX_HITS_PER_TASK. */
  total: number
}
export interface SearchOptions { regex?: boolean }

/** Splits a query into lowercase terms: words, or "quoted phrases" kept whole. */
export function parseQuery(query: string): string[] {
  const terms: string[] = []
  for (const m of query.matchAll(/"([^"]*)"|(\S+)/g)) {
    const term = (m[1] ?? m[2]).trim().toLowerCase()
    if (term && !terms.includes(term)) terms.push(term)
  }
  return terms
}

/** Decides whether a text matches, and where (sorted, merged ranges). */
interface Matcher { test(text: string): boolean; ranges(text: string): [number, number][] }

function merge(all: [number, number][]): [number, number][] {
  all.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const r of all) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  return merged
}

/** Every term must occur; matching ignores case. */
function termMatcher(terms: string[]): Matcher {
  const ranges = (text: string) => {
    const lower = text.toLowerCase()
    const all: [number, number][] = []
    for (const term of terms) {
      for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) all.push([at, at + term.length])
    }
    return merge(all)
  }
  return { test: (text) => { const lower = text.toLowerCase(); return terms.every((term) => lower.includes(term)) }, ranges }
}

/** The whole query is one case-insensitive regular expression. Empty matches are ignored. */
function regexMatcher(re: RegExp): Matcher {
  const global = new RegExp(re.source, 'gi')
  return {
    test: (text) => { for (const m of text.matchAll(global)) if (m[0]) return true; return false },
    ranges: (text) => merge([...text.matchAll(global)].filter((m) => m[0]).map((m) => [m.index, m.index + m[0].length] as [number, number])),
  }
}

/** The matcher for a query, or null when there is nothing to search for (too short, or an invalid expression). */
export function compileQuery(query: string, { regex }: SearchOptions = {}): Matcher | null {
  if (query.trim().length < MIN_SEARCH_LENGTH) return null
  if (regex) {
    try { return regexMatcher(new RegExp(query, 'i')) } catch { return null }
  }
  const terms = parseQuery(query)
  return terms.length ? termMatcher(terms) : null
}

/** Is this a regular expression that does not parse? (A message for the search box.) */
export function invalidRegex(query: string): boolean {
  try { new RegExp(query, 'i'); return false } catch { return true }
}

const searchable = (m: ChatMessage): string | undefined =>
  m.kind === 'user' || m.kind === 'assistant' || m.kind === 'error' || m.kind === 'note' ? m.text : undefined

/** A window of `text` around the first match, cut into matching and non-matching segments. */
function snippetOf(text: string, found: [number, number][]): Segment[] {
  const start = Math.max(0, (found[0]?.[0] ?? 0) - SNIPPET_BEFORE)
  const end = Math.min(text.length, start + SNIPPET_LENGTH)
  const segments: Segment[] = []
  let at = start
  const push = (to: number, match: boolean) => { if (to > at) { segments.push({ text: text.slice(at, to), match }); at = to } }
  for (const [from, to] of found) {
    if (from >= end) break
    push(from, false)
    push(Math.min(to, end), true)
  }
  push(end, false)
  const flat = segments.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ') }))
  if (start > 0) flat[0].text = '…' + flat[0].text
  if (end < text.length) flat[flat.length - 1].text += '…'
  return flat
}

/** A snippet of `text` with the given words highlighted. */
export const snippet = (text: string, terms: string[]): Segment[] => snippetOf(text, termMatcher(terms).ranges(text))

/**
 * Literal (or regular expression) case-insensitive search of a project's task conversations, including the Engage
 * ones. Literal queries need every term in a message; the task's name matches too. Tool calls and thinking are not searched.
 */
export function searchProject(project: Project, query: string, options: SearchOptions = {}): TaskResult[] {
  const matcher = compileQuery(query, options)
  if (!matcher) return []
  const results: TaskResult[] = []
  for (const task of project.tasks) {
    const label = taskLabel(task)
    const titleMatch = matcher.test(label)
    const hits: Hit[] = []
    let total = 0
    const scan = (source: HitSource, messages: ChatMessage[]) => messages.forEach((m, index) => {
      const text = searchable(m)
      if (text === undefined || !matcher.test(text)) return
      total++
      if (hits.length < MAX_HITS_PER_TASK) hits.push({ source, index, kind: m.kind, segments: snippetOf(text, matcher.ranges(text)) })
    })
    scan('task', task.messages)
    if (task.engage) scan('engage', task.engage.messages)
    for (const past of task.engagements ?? []) scan('past', past.messages)
    if (titleMatch || total) results.push({ taskId: task.id, label, archived: !!task.archived, titleMatch, hits, total })
  }
  return results
}
