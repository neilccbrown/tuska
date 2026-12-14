/**
 * The changes between two copies of the saved state, so that several clients can share it: each sends only what it changed
 * (see electron/stateHub.ts and src/platform/sync.ts). Lists of things with identities (`_k`, else `id`) are merged item by
 * item, so two clients can change different projects, tasks or messages at once. Anything else is replaced whole, and for
 * the same value the change the server receives last wins.
 *
 * Used by the server and the page, so it must not depend on either.
 */
export type Segment = string | { k: string }
export type Op =
  | { p: Segment[]; set: unknown }
  | { p: Segment[]; del: true }
  | { p: Segment[]; ins: unknown; after: string | null }
  | { p: Segment[]; rm: string }
  | { p: Segment[]; order: string[] }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export function keyOf(v: unknown): string | undefined {
  if (!isObj(v)) return undefined
  const k = v._k ?? v.id
  return typeof k === 'string' && k ? k : undefined
}

/** The keys of a list's items, or undefined if it is not a list whose items all have different keys. */
function keys(a: unknown[]): string[] | undefined {
  const out = a.map(keyOf)
  return out.every((k) => k !== undefined) && new Set(out).size === out.length ? (out as string[]) : undefined
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  if (!isObj(a) || !isObj(b)) return false
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]))
}

/** What turns `from` into `to`. Both are plain JSON values. */
export function diff(from: unknown, to: unknown, p: Segment[] = [], out: Op[] = []): Op[] {
  if (from === to) return out
  if (isObj(from) && isObj(to)) {
    for (const k of Object.keys(from)) if (from[k] !== undefined && to[k] === undefined) out.push({ p: [...p, k], del: true })
    for (const k of Object.keys(to)) {
      if (to[k] === undefined) continue
      if (from[k] === undefined) out.push({ p: [...p, k], set: to[k] })
      else diff(from[k], to[k], [...p, k], out)
    }
  } else if (Array.isArray(from) && Array.isArray(to) && keys(from) && keys(to)) {
    const before = keys(from)!, after = keys(to)!
    const old = new Map(before.map((k, i) => [k, from[i]]))
    const kept = new Set(after)
    for (const k of before) if (!kept.has(k)) out.push({ p, rm: k })
    after.forEach((k, i) => {
      if (old.has(k)) diff(old.get(k), to[i], [...p, { k }], out)
      else out.push({ p, ins: to[i], after: i ? after[i - 1] : null })
    })
    const common = before.filter((k) => kept.has(k))
    const now = after.filter((k) => old.has(k))
    if (common.some((k, i) => now[i] !== k)) out.push({ p, order: after })
  } else if (!same(from, to)) {
    out.push({ p, set: to })
  }
  return out
}

/** Names a path may not use: a change comes from the network, and must not reach an object's prototype. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])

function step(node: unknown, s: Segment): unknown {
  if (typeof s === 'string') return isObj(node) && !FORBIDDEN.has(s) ? node[s] : undefined
  return Array.isArray(node) ? node.find((x) => keyOf(x) === s.k) : undefined
}

/**
 * Applies changes to `root` in place (which may be reactive). A change to something that is no longer there, because
 * another client removed it, is dropped.
 */
export function applyOps(root: object, ops: Op[]): void {
  for (const op of ops) {
    if ('ins' in op || 'rm' in op || 'order' in op) {
      const list = op.p.reduce<unknown>(step, root)
      if (!Array.isArray(list)) continue
      if ('rm' in op) {
        const i = list.findIndex((x) => keyOf(x) === op.rm)
        if (i >= 0) list.splice(i, 1)
      } else if ('ins' in op) {
        const value = structuredClone(op.ins)
        const at = list.findIndex((x) => keyOf(x) === keyOf(value))
        if (at >= 0) { list[at] = value; continue }
        const prev = op.after === null ? -1 : list.findIndex((x) => keyOf(x) === op.after)
        list.splice(op.after === null ? 0 : prev < 0 ? list.length : prev + 1, 0, value)
      } else {
        const rank = new Map(op.order.map((k, i) => [k, i]))
        const sorted = [...list].sort((a, b) => (rank.get(keyOf(a)!) ?? op.order.length) - (rank.get(keyOf(b)!) ?? op.order.length))
        list.splice(0, list.length, ...sorted)
      }
      continue
    }
    const last = op.p[op.p.length - 1]
    if (typeof last !== 'string' || FORBIDDEN.has(last)) continue
    const parent = op.p.slice(0, -1).reduce<unknown>(step, root)
    if (!isObj(parent)) continue
    if ('del' in op) delete parent[last]
    else parent[last] = typeof op.set === 'object' && op.set !== null ? structuredClone(op.set) : op.set
  }
}

/** As `applyOps`, but gives a new root and leaves `root` and everything in it as they were: what changes is copied. */
export function withOps<T extends object>(root: T, ops: Op[]): T {
  const out = { ...root }
  const copies = new WeakSet<object>()
  for (const op of ops) {
    let node: unknown = out
    for (const s of 'ins' in op || 'rm' in op || 'order' in op ? op.p : op.p.slice(0, -1)) {
      let child = step(node, s)
      if (typeof child !== 'object' || child === null) break // nothing there, so `applyOps` will drop the change
      if (!copies.has(child)) {
        const copy = Array.isArray(child) ? [...child] : { ...child }
        copies.add(copy)
        if (typeof s === 'string') (node as Obj)[s] = copy
        else (node as unknown[])[(node as unknown[]).indexOf(child)] = copy
        child = copy
      }
      node = child
    }
    applyOps(out, [op])
  }
  return out
}
