import { ref } from 'vue'

/** The path of the file with unsaved edits in the open file view, if any. */
export const unsavedFile = ref<string>()

/** Registered by the open file view: saves its unsaved edits and says whether that worked. */
let saver: (() => Promise<boolean>) | undefined
export function setLeaveSaver(fn: (() => Promise<boolean>) | undefined) { saver = fn }

/**
 * Called before leaving the file view for something else: saves unsaved edits. Only if that fails (the file changed
 * on disk, say) does it ask before throwing the edits away. True if it is fine to carry on.
 */
export async function leaveFile(): Promise<boolean> {
  if (!unsavedFile.value) return true
  if (saver && await saver()) return true
  return window.confirm(`${unsavedFile.value} could not be saved. Discard the unsaved changes?`)
}
