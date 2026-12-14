import { describe, expect, it } from 'vitest'
import { restoreTypes } from '../../src/model/persist'
import type { Project } from '../../src/model/types'

const typeAfter = (task: object) => {
  const projects = [{ tasks: [task] }] as unknown as Project[]
  restoreTypes(projects)
  return projects[0]!.tasks[0]!.type
}

describe('restoreTypes', () => {
  it('makes a task with a sent or queued prompt a free text one', () => {
    expect(typeAfter({ messages: [{ kind: 'user', text: 'hi' }] })).toBe('prompt')
    expect(typeAfter({ messages: [], queued: [{ id: 'q', text: 'hi' }] })).toBe('prompt')
  })

  it('leaves an unsent task to choose, and a chosen type alone', () => {
    expect(typeAfter({ messages: [] })).toBeUndefined()
    expect(typeAfter({ messages: [], queued: [] })).toBeUndefined()
    expect(typeAfter({ type: 'fix-ci', messages: [{ kind: 'user', text: 'hi' }] })).toBe('fix-ci')
  })
})
