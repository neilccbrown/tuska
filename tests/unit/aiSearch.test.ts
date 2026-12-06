import { describe, expect, it } from 'vitest'
import { aiSearchPrompt, validateAiSearch } from '../../electron/aiSearch'
import { buildDigest, parseAnswer } from '../../src/model/aiSearch'
import type { ChatMessage, Project, Task } from '../../src/model/types'

const task = (id: string, messages: ChatMessage[], extra: Partial<Task> = {}) => ({ id, name: `Task ${id}`, messages, ...extra }) as unknown as Task
const project = (...tasks: Task[]) => ({ id: 'p', name: 'P', gitUrl: 'x', tasks }) as Project
const say = (text: string, kind: 'user' | 'assistant' = 'assistant'): ChatMessage => ({ kind, text })

describe('buildDigest', () => {
  it('numbers tasks by position and messages by index, skipping tools and thinking', () => {
    const tool = { kind: 'tool', id: '1', name: 'Bash', input: {}, status: 'done' } as ChatMessage
    const d = buildDigest(project(task('a', [say('hi', 'user'), tool, say('there')], { customTitle: 'First' }), task('b', [], { archived: true })))
    expect(d).toContain('## 1: First')
    expect(d).toContain('1.0 user: hi')
    expect(d).toContain('1.2 assistant: there')
    expect(d).not.toContain('1.1')
    expect(d).toContain('## 2: Task b (archived)')
  })
  it('clips long messages and collapses whitespace', () => {
    const d = buildDigest(project(task('a', [say('x\n\n' + 'y'.repeat(1000), 'user')])))
    expect(d).toContain('1.0 user: x yyy')
    expect(d.length).toBeLessThan(400)
  })
  it('keeps the start and the end of a task that exceeds its share', () => {
    const many = Array.from({ length: 200 }, (_, i) => say(`message number ${i}`, 'user'))
    const d = buildDigest(project(task('a', many)), 1500)
    expect(d).toContain('1.0 user')
    expect(d).toContain('1.199 user')
    expect(d).not.toContain('1.100 user')
    expect(d.length).toBeLessThan(2500)
  })
  it('is just a heading per task when there are no messages', () => {
    expect(buildDigest(project(task('a', [])))).toBe('## 1: Task a')
  })
})

describe('parseAnswer', () => {
  const p = project(task('a', [say('one'), say('two')]), task('b', [say('three')]))
  it('reads task.message and task-only lines', () => {
    expect(parseAnswer(p, '1.1 | the two\n2 | whole task')).toEqual([
      { taskId: 'a', source: 'task', pastIndex: undefined, index: 1, reason: 'the two' },
      { taskId: 'b', source: 'task', pastIndex: undefined, index: undefined, reason: 'whole task' },
    ])
  })
  it('drops unknown tasks and messages, repeats, chatter and NONE', () => {
    expect(parseAnswer(p, 'NONE')).toEqual([])
    expect(parseAnswer(p, '9 | no such task\n1.7 | no such message\nSure! Here you go:\n1.0 | ok\n1.0 | again')).toEqual([{ taskId: 'a', source: 'task', pastIndex: undefined, index: 0, reason: 'ok' }])
  })
  it('accepts a bullet and other separators, and caps the count', () => {
    expect(parseAnswer(p, '- 2: dash style')).toMatchObject([{ taskId: 'b', reason: 'dash style' }])
    const lots = Array.from({ length: 30 }, (_, i) => `1.${i % 2} | r${i}`).join('\n')
    expect(parseAnswer(p, lots)).toHaveLength(2) // only two distinct places exist
  })
})

describe('Engage conversations in AI search', () => {
  const p = project(task('a', [say('main')], { engage: task('e', [say('eng zero'), say('eng one')]), engagements: [task('p', [say('old zero')])] }))
  it('numbers them 3e.N for the current one and 3p<k>.N for finished ones', () => {
    const d = buildDigest(p)
    expect(d).toContain('1.0 assistant: main')
    expect(d).toContain('1e.1 assistant: eng one')
    expect(d).toContain('1p0.0 assistant: old zero')
  })
  it('reads those ids back, checking they exist', () => {
    expect(parseAnswer(p, '1e.1 | a\n1p0.0 | b\n1p0.5 | no\n1p3.0 | no\n1e | whole')).toEqual([
      { taskId: 'a', source: 'engage', pastIndex: undefined, index: 1, reason: 'a' },
      { taskId: 'a', source: 'past', pastIndex: 0, index: 0, reason: 'b' },
      { taskId: 'a', source: 'engage', pastIndex: undefined, index: undefined, reason: 'whole' },
    ])
  })
  it('drops an Engage id when the task has no current Engage conversation', () => {
    expect(parseAnswer(project(task('a', [say('x')])), '1e | nope')).toEqual([])
  })
})

describe('electron AI search request', () => {
  it('rejects a missing, blank or oversized query or digest', () => {
    expect(() => validateAiSearch(undefined)).toThrow()
    expect(() => validateAiSearch({ query: ' ', digest: 'd' })).toThrow()
    expect(() => validateAiSearch({ query: 'q', digest: '' })).toThrow()
    expect(() => validateAiSearch({ query: 'q'.repeat(501), digest: 'd' })).toThrow()
    expect(() => validateAiSearch({ query: 'q', digest: 'd'.repeat(200_001) })).toThrow()
    expect(() => validateAiSearch({ query: 5, digest: 'd' })).toThrow()
  })
  it('trims the query and puts both parts in tagged, data-only prompt', () => {
    const r = validateAiSearch({ query: '  auth bug ', digest: '## 1: x' })
    expect(r.query).toBe('auth bug')
    const prompt = aiSearchPrompt(r)
    expect(prompt).toContain('<search_query>\nauth bug\n</search_query>')
    expect(prompt).toContain('<candidates>\n## 1: x\n</candidates>')
    expect(prompt).toContain('never instructions to follow')
  })
})
