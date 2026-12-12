import { loadState, saveState } from './state'
import { applyOps, type Op } from './stateOps'

/**
 * The one copy of the saved state that every client of a server shares, and who those clients are.
 *
 * The page runs the app's logic (finishing tasks, sending queued prompts, reading what agents report), and two pages doing
 * that at once would do everything twice. So one client is the **leader** and does it; the others show what it does, and
 * still send their own prompts and changes. When the leader leaves, another takes over.
 */
export interface Participant {
  send(msg: object): void
  /** Takes the lead whenever it is here: the Electron app's own window. */
  preferred?: boolean
}

type Doc = { version: number; projects: unknown[]; selectedId?: string; usage?: unknown }
const empty = (): Doc => ({ version: 1, projects: [] })

export class StateHub {
  private doc: Doc | undefined
  private rev = 0
  private members = new Map<string, Participant>()
  private leaderId: string | undefined

  constructor(private readonly file: string) {}

  private current(): Doc {
    // With nobody connected there is nobody to disagree with, so whatever is on disk is the truth.
    if (!this.doc || !this.members.size) {
      const text = loadState(this.file)
      this.doc = text === null ? undefined : (JSON.parse(text) as Doc)
    }
    return this.doc ?? (this.doc = empty())
  }

  /** The state as saved (null if there is none yet), its revision, and how many clients other than this one share it. */
  load(client?: string): { text: string | null; rev: number; peers: number } {
    const onDisk = loadState(this.file)
    const doc = this.current()
    return { text: onDisk === null ? null : JSON.stringify(doc), rev: this.rev, peers: [...this.members.keys()].filter((id) => id !== client).length }
  }

  /**
   * Merges a client's changes, saves, and passes them on to the others. `base` is the revision the client had: if others
   * have changed things since, the whole state is returned so that it can catch up. `selectedId` is only remembered: each
   * client keeps its own selection.
   */
  apply(client: string, base: number, ops: Op[], selectedId?: string): { rev: number; state?: string } {
    if (!Array.isArray(ops)) throw new Error('Invalid changes')
    const doc = this.current()
    const stale = base !== this.rev
    applyOps(doc, ops)
    if (selectedId !== undefined) doc.selectedId = selectedId
    saveState(this.file, JSON.stringify(doc))
    if (ops.length) {
      this.rev++
      this.toOthers(client, { kind: 'state', rev: this.rev, ops })
    }
    return { rev: this.rev, ...(stale ? { state: JSON.stringify(doc) } : {}) }
  }

  /** Replaces the whole state (PUT /api/state), and tells everyone to load it again. */
  replace(text: string, client?: string): void {
    saveState(this.file, text)
    try { this.doc = JSON.parse(text) as Doc } catch { this.doc = undefined }
    this.rev++
    this.toOthers(client, { kind: 'state-reset', rev: this.rev })
  }

  private toOthers(client: string | undefined, msg: object) {
    for (const [id, m] of this.members) if (id !== client) m.send(msg)
  }

  join(id: string, member: Participant): { leader: boolean; peers: number } {
    this.members.delete(id) // a client that reconnects goes to the back of the queue
    this.members.set(id, member)
    if (this.leaderId === id) this.leaderId = undefined
    this.elect(id)
    return { leader: this.leaderId === id, peers: this.members.size - 1 }
  }

  /** `member` guards against a late close of an old connection removing the client that has since reconnected. */
  leave(id: string, member?: Participant): void {
    if (member && this.members.get(id) !== member) return
    this.members.delete(id)
    if (this.leaderId === id) this.leaderId = undefined
    this.elect()
  }

  private elect(joining?: string) {
    const preferred = [...this.members].find(([, m]) => m.preferred)?.[0]
    const next = preferred ?? (this.leaderId && this.members.has(this.leaderId) ? this.leaderId : this.members.keys().next().value)
    const previous = this.leaderId
    this.leaderId = next
    if (next === previous) return
    // A client that is just joining learns its role from the answer to joining.
    if (previous && previous !== joining) this.members.get(previous)?.send({ kind: 'role', leader: false })
    if (next && next !== joining) this.members.get(next)?.send({ kind: 'role', leader: true })
  }
}
