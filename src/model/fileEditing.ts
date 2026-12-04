import { ref } from 'vue'

/** The path of the file with unsaved edits in the open file view, if any. */
export const unsavedFile = ref<string>()

/** Asks before throwing away unsaved edits. True if it is fine to carry on. */
export function confirmLeave(): boolean {
  return !unsavedFile.value || window.confirm(`${unsavedFile.value} has unsaved changes. Discard them?`)
}
