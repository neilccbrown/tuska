import { describe, expect, it } from 'vitest'
import { ARCHIVED_INPUT_CHARS, trimArchived } from '../../src/model/archiveTrim'
import { deserialize, serialize } from '../../src/model/persist'
import type { Task } from '../../src/model/types'

const long = 'x'.repeat(500)
const tool = (name: string, input: object) => ({ kind: 'tool', id: name, name, input, status: 'ok', output: 'out', patch: ['+a'] })
const task = (over: object = {}) => ({ id: 't', name: 't', status: 'done', draft: '', messages: [
  { kind: 'assistant', text: long },
  tool('Bash', { command: long, description: 'd' }),
  tool('Edit', { file_path: 'a.ts', old_string: long, new_string: long }),
  tool('TodoWrite', { todos: [long] }),
  tool('Read', { file_path: 'short' }),
  tool('AskUserQuestion', { questions: [long] }),
  { kind: 'approval', id: 'a', toolName: 'Bash', input: { command: long }, state: 'allowed' },
], ...over }) as unknown as Task

describe('trimming an archived task', () => {
  it('drops tool output and cuts input, keeping what was said and asked', () => {
    const t = task({ engage: task(), engagements: [task()] })
    trimArchived(t)
    for (const each of [t, t.engage!, t.engagements![0]]) {
      const [said, bash, edit, todo, read, question, approval] = each.messages as any[]
      expect(said.text).toBe(long)
      expect(bash.input).toEqual({ command: `${long.slice(0, ARCHIVED_INPUT_CHARS)}…` })
      expect(edit.input).toEqual({ file_path: 'a.ts' })
      expect(todo.input.detail).toHaveLength(ARCHIVED_INPUT_CHARS + 1)
      expect(read.input).toEqual({ file_path: 'short' })
      for (const m of [bash, edit, todo, read]) expect([m.output, m.patch, m.trimmed]).toEqual([undefined, undefined, true])
      expect(question.output).toBe('out')
      expect(approval.input.command).toHaveLength(ARCHIVED_INPUT_CHARS + 1)
    }
    const once = JSON.stringify(t)
    trimArchived(t)
    expect(JSON.stringify(t)).toBe(once)
  })

  it('happens on loading to tasks already archived, and not to others', () => {
    const saved = serialize([{ id: 'p', name: 'P', gitUrl: 'u', tasks: [task({ id: 'old', archived: true }), task({ id: 'live' })] }], undefined)
    for (const live of [false, true]) {
      const [old, current] = deserialize(saved, live).projects[0].tasks
      expect((old.messages[1] as any).output).toBeUndefined()
      expect((current.messages[1] as any).output).toBe('out')
    }
  })
})
