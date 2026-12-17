import { t } from '../i18n'
import { poolCounts } from './store'
import type { Project } from './types'

/** The "+ New X task" button text, with the project's pool state appended when it keeps one. */
export function newTaskLabel(p: Project): string {
  const c = poolCounts(p)
  const base = t('task.new', { project: p.name })
  if (!c) return base
  return base + (c.preparing ? t('task.pooledAndPooling', { n: c.ready, m: c.preparing }) : t('task.pooled', { n: c.ready }))
}
