import type { Task } from './types'

/** What to call a task in the UI: its title once it has one, otherwise "Task N". */
export const taskLabel = (task: Task) => task.title || task.name
