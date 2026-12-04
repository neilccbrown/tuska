import type { Project } from './types'

/**
 * Moves a task next to another task in the same project (before it, or after it when `after` is set).
 * Returns false when nothing changed (unknown ids, same task, or the task is already there).
 */
export function moveTask(project: Project, taskId: string, targetId: string, after: boolean): boolean {
  if (taskId === targetId) return false
  const from = project.tasks.findIndex((t) => t.id === taskId)
  if (from < 0 || !project.tasks.some((t) => t.id === targetId)) return false
  const [task] = project.tasks.splice(from, 1)
  let to = project.tasks.findIndex((t) => t.id === targetId)
  if (after) to++
  project.tasks.splice(to, 0, task)
  return project.tasks.findIndex((t) => t.id === taskId) !== from
}
