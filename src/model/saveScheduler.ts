/**
 * When to save. An ordinary change is saved a short while after the first one (later ones join it, so a steady
 * stream of changes still saves at that rate). A change to nothing but a task's draft, which happens at every
 * keystroke, waits for a pause in the typing instead, but never longer than `draftMax` after the first unsaved change.
 */
export function createSaveScheduler(save: () => void, opts: { delay: () => number; draftQuiet?: number; draftMax?: number }) {
  const draftQuiet = opts.draftQuiet ?? 1000
  const draftMax = opts.draftMax ?? 3000
  let timer: ReturnType<typeof setTimeout> | undefined
  let urgent = false // an ordinary change is waiting, so the timer is not to be pushed back
  let firstDirty = 0

  const run = () => { cancel(); save() }
  function cancel() {
    clearTimeout(timer)
    timer = undefined
    urgent = false
    firstDirty = 0
  }

  return {
    changed(draftOnly: boolean) {
      const now = Date.now()
      firstDirty ||= now
      if (!draftOnly) {
        if (timer && urgent) return
        urgent = true
        clearTimeout(timer)
        timer = setTimeout(run, opts.delay())
        return
      }
      if (timer && urgent) return
      clearTimeout(timer)
      timer = setTimeout(run, Math.min(draftQuiet, Math.max(0, firstDirty + draftMax - now)))
    },
    /** Saves at once if anything is waiting. */
    flush() { if (timer) run() },
    /** For a save made by other means: nothing is waiting any more. */
    cancel,
    get pending() { return !!timer },
  }
}

const withoutDrafts = (json: string) => json.replace(/"draft":"(?:[^"\\]|\\.)*"/g, '"draft":""')

/** True if the only difference between two `stateChanges` readings is in drafts. */
export function onlyDraftsChanged(now: unknown[], before: unknown[] | undefined): boolean {
  if (!before || now.length !== before.length) return false
  let differed = false
  for (let i = 0; i < now.length; i++) {
    const a = now[i], b = before[i]
    if (a === b) continue
    if (typeof a !== 'string' || typeof b !== 'string' || withoutDrafts(a) !== withoutDrafts(b)) return false
    differed = true
  }
  return differed
}
