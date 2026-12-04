import { describe, expect, it } from 'vitest'
import { renameTask, taskLabel } from '../../src/model/taskLabel'
import type { Task } from '../../src/model/types'

const task = (extra: Partial<Task> = {}) => ({ id: 't', name: 'Task 1', status: 'idle', title: 'AI title', ...extra }) as Task

describe('taskLabel / renameTask', () => {
  it('prefers the manual name over the AI title', () => {
    const t = task()
    renameTask(t, '  Mine  ')
    expect(taskLabel(t)).toBe('Mine')
  })
  it('falls back to the AI title when the name is blanked', () => {
    const t = task({ customTitle: 'Mine' })
    renameTask(t, '   ')
    expect(taskLabel(t)).toBe('AI title')
  })
})
