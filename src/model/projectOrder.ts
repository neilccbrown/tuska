import type { Project } from './types'

/**
 * Moves a project next to another project (before it, or after it when `after` is set), in place.
 * Returns false when nothing changed (unknown ids, same project, or the project is already there).
 */
export function moveProject(projects: Project[], projectId: string, targetId: string, after: boolean): boolean {
  if (projectId === targetId) return false
  const from = projects.findIndex((p) => p.id === projectId)
  if (from < 0 || !projects.some((p) => p.id === targetId)) return false
  const [project] = projects.splice(from, 1)
  let to = projects.findIndex((p) => p.id === targetId)
  if (after) to++
  projects.splice(to, 0, project)
  return projects.findIndex((p) => p.id === projectId) !== from
}
