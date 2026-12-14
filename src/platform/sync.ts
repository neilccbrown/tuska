import { applyOps, diff, withOps, type Op } from '../../electron/stateOps'

/**
 * A client's half of sharing the saved state with other clients of the same server (the server's half is
 * electron/stateHub.ts). It keeps a copy of what the server has; a save sends the difference from it, and others' changes are
 * applied to both it and the running app. Everything runs one at a time, in order.
 */
export interface SyncTransport {
  load(): Promise<{ text: string | null; rev: number; peers: number }>
  send(base: number, ops: Op[], selectedId: string | undefined): Promise<{ rev: number; state?: string }>
}

export type SyncMessage = { kind: 'state'; rev: number; ops: Op[] } | { kind: 'state-reset'; rev: number }

type Doc = Record<string, unknown>

/** The shared part of a saved state, and this client's own selection, which is not shared. */
function split(state: string | object | null): { doc: Doc; selectedId?: string } {
  let parsed: Doc = {}
  try { parsed = (typeof state === 'string' ? (state ? JSON.parse(state) : {}) : (state ?? {})) as Doc } catch { /* treated as empty, as deserialize does */ }
  const { selectedId, ...doc } = parsed
  return { doc: { version: 1, projects: [], ...doc }, selectedId: typeof selectedId === 'string' ? selectedId : undefined }
}

export class SyncClient {
  /** Whether this client runs the app's background work and reads agents' events. */
  leader = true
  /** How many other clients shared the state when it was loaded. */
  peers = 0
  private base: Doc = split(null).doc
  private rev = 0
  private selectedId: string | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private source?: () => object
  private apply?: (ops: Op[]) => void

  constructor(private readonly transport: SyncTransport) {}

  /**
   * `source` gives the app's state as it would be saved; `apply` makes others' changes to the running app. Parts of the state
   * that have not changed may be the same objects as last time, which makes comparing them free; they are never changed here.
   */
  connect(source: () => object, apply: (ops: Op[]) => void) {
    this.source = source
    this.apply = apply
  }

  private enqueue<T>(job: () => Promise<T> | T): Promise<T> {
    const result = this.queue.then(job)
    this.queue = result.catch(() => {})
    return result
  }

  load(): Promise<string | null> {
    return this.enqueue(async () => {
      const { text, rev, peers } = await this.transport.load()
      const { doc, selectedId } = split(text)
      this.base = doc
      this.rev = rev
      this.peers = peers
      this.selectedId = selectedId
      return text
    })
  }

  save(json: string): Promise<void> {
    // Read the app's state when this runs, not now: others' changes may be applied while this waits its turn, and a copy from
    // before them would look like a request to undo them.
    return this.enqueue(() => this.push(this.source ? this.source() : json))
  }

  /** Sends anything not yet sent, so that the server and the other clients have it before what comes next. */
  async flush(): Promise<void> {
    await Promise.resolve() // lets the caller finish changing the state it is about to act on
    if (this.source) await this.save('') // the text is only used without a source
  }

  private async push(state: string | object) {
    const { doc, selectedId } = split(state)
    const ops = diff(this.base, doc)
    if (!ops.length && selectedId === this.selectedId) { this.base = doc; return }
    const reply = await this.transport.send(this.rev, ops, selectedId)
    this.selectedId = selectedId
    if (reply.state !== undefined) this.reconcile(split(reply.state).doc, doc, reply.rev)
    else { this.base = doc; this.rev = reply.rev }
  }

  /** Takes on the server's state, keeping what has changed here since `had` (the last state the server saw from us). */
  private reconcile(server: Doc, had: Doc, rev: number) {
    this.rev = rev
    this.base = server
    if (!this.source) return
    const current = split(this.source()).doc
    const target = structuredClone(server)
    applyOps(target, diff(had, current))
    this.apply?.(diff(current, target))
  }

  receive(msg: SyncMessage): Promise<void> {
    return this.enqueue(async () => {
      if (msg.kind === 'state') {
        if (msg.rev <= this.rev) return
        if (msg.rev === this.rev + 1) {
          this.base = withOps(this.base, msg.ops) // copied: parts of it may be the source's own
          this.apply?.(msg.ops)
          this.rev = msg.rev
          return
        }
      }
      await this.pull() // something was missed, or the whole state was replaced
    })
  }

  private async pull() {
    const { text, rev, peers } = await this.transport.load()
    this.peers = peers
    this.reconcile(split(text).doc, this.base, rev)
  }

  /** After the connection was lost: catch up with whatever happened meanwhile (the server may have restarted). */
  resync(): Promise<void> {
    return this.enqueue(() => this.pull())
  }
}

/**
 * Keeps an interrupt behind the prompt it is meant to stop. A prompt goes only after the state has been sent, so an interrupt
 * pressed at once could otherwise reach the server before the agent has started, and do nothing.
 */
export function orderedSends() {
  const sending = new Map<string, Promise<unknown>>()
  return {
    send<T>(taskId: string, send: () => Promise<T>): Promise<T> {
      const result = send()
      sending.set(taskId, result.catch(() => {}))
      return result
    },
    async interrupt<T>(taskId: string, interrupt: () => Promise<T>): Promise<T> {
      await sending.get(taskId)
      return interrupt()
    },
  }
}
