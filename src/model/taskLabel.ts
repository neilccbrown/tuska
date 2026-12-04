import type { Task } from './types'

/** What to call a task in the UI: the user's own name if set, else its AI title, otherwise "Task N". */
export const taskLabel = (task: Task) => task.customTitle || task.title || task.name

/** Applies a rename: surrounding whitespace is trimmed, and a blank name clears the override. */
export function renameTask(task: Task, name: string) {
  const trimmed = name.trim()
  if (trimmed) task.customTitle = trimmed
  else delete task.customTitle
}
