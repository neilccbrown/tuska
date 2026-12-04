import { describe, expect, it } from 'vitest'
import { moveTask } from '../../src/model/taskOrder'
import type { Project, Task } from '../../src/model/types'

const project = (...ids: string[]) => ({ id: 'p', tasks: ids.map((id) => ({ id }) as Task) }) as Project
const order = (p: Project) => p.tasks.map((t) => t.id).join('')

describe('moveTask', () => {
  it('moves a task before a later one', () => {
    const p = project('a', 'b', 'c')
    expect(moveTask(p, 'a', 'c', false)).toBe(true)
    expect(order(p)).toBe('bac')
  })
  it('moves a task after a later one', () => {
    const p = project('a', 'b', 'c')
    expect(moveTask(p, 'a', 'c', true)).toBe(true)
    expect(order(p)).toBe('bca')
  })
  it('moves a task up, before and after', () => {
    const p = project('a', 'b', 'c')
    moveTask(p, 'c', 'a', false)
    expect(order(p)).toBe('cab')
    moveTask(p, 'b', 'c', true)
    expect(order(p)).toBe('cba')
  })
  it('reports no change when the task would stay where it is', () => {
    const p = project('a', 'b', 'c')
    expect(moveTask(p, 'a', 'b', false)).toBe(false)
    expect(moveTask(p, 'b', 'a', true)).toBe(false)
    expect(moveTask(p, 'b', 'b', true)).toBe(false)
    expect(order(p)).toBe('abc')
  })
  it('ignores unknown ids', () => {
    const p = project('a', 'b')
    expect(moveTask(p, 'x', 'a', false)).toBe(false)
    expect(moveTask(p, 'a', 'x', false)).toBe(false)
    expect(order(p)).toBe('ab')
  })
})
