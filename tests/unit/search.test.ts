import { describe, expect, it } from 'vitest'
import { invalidRegex, MAX_HITS_PER_TASK, parseQuery, searchProject, snippet } from '../../src/model/search'
import type { ChatMessage, Project, Task } from '../../src/model/types'

const task = (id: string, messages: ChatMessage[], extra: Partial<Task> = {}) => ({ id, name: `Task ${id}`, messages, ...extra }) as unknown as Task
const project = (...tasks: Task[]) => ({ id: 'p', name: 'P', gitUrl: 'x', tasks }) as Project
const say = (text: string, kind: 'user' | 'assistant' = 'assistant'): ChatMessage => ({ kind, text })

describe('parseQuery', () => {
  it('splits words, keeps quoted phrases, lowercases and drops repeats', () => {
    expect(parseQuery('Foo "Bar Baz" foo')).toEqual(['foo', 'bar baz'])
  })
  it('is empty for blank or empty quotes', () => {
    expect(parseQuery('   ')).toEqual([])
    expect(parseQuery('""')).toEqual([])
  })
})

describe('searchProject', () => {
  it('finds nothing for an empty or one-character query', () => {
    const p = project(task('a', [say('hello')]))
    expect(searchProject(p, '')).toEqual([])
    expect(searchProject(p, ' h ')).toEqual([])
  })
  it('matches case-insensitively and reports the message index and kind', () => {
    const r = searchProject(project(task('a', [say('hi', 'user'), say('The Flaky TEST')])), 'flaky test')
    expect(r).toHaveLength(1)
    expect(r[0].hits.map((h) => [h.index, h.kind])).toEqual([[1, 'assistant']])
  })
  it('requires every term in one message', () => {
    const p = project(task('a', [say('alpha only'), say('beta only'), say('alpha and beta')]))
    expect(searchProject(p, 'alpha beta')[0].hits.map((h) => h.index)).toEqual([2])
  })
  it('treats a quoted phrase as one term', () => {
    const p = project(task('a', [say('red green'), say('green red')]))
    expect(searchProject(p, '"green red"')[0].hits.map((h) => h.index)).toEqual([1])
  })
  it('treats regex characters literally', () => {
    const p = project(task('a', [say('call f(x) now'), say('plain')]))
    expect(searchProject(p, 'f(x)')[0].hits.map((h) => h.index)).toEqual([0])
    expect(searchProject(p, '.*')).toEqual([])
  })
  it('skips tool calls and thinking', () => {
    const tool = { kind: 'tool', id: '1', name: 'Bash', input: { command: 'needle' }, status: 'done', output: 'needle' } as ChatMessage
    const think = { kind: 'thinking', text: 'needle' } as ChatMessage
    expect(searchProject(project(task('a', [tool, think])), 'needle')).toEqual([])
  })
  it('matches a task name even without message matches, and includes archived tasks', () => {
    const r = searchProject(project(task('a', [], { customTitle: 'Fix login', archived: true })), 'login')
    expect(r).toMatchObject([{ taskId: 'a', titleMatch: true, archived: true, total: 0, hits: [] }])
  })
  it('omits tasks with no match, and keeps task order', () => {
    const p = project(task('a', [say('x match')]), task('b', [say('none')]), task('c', [say('match y')]))
    expect(searchProject(p, 'match').map((r) => r.taskId)).toEqual(['a', 'c'])
  })
  it('caps listed hits per task but counts them all', () => {
    const many = Array.from({ length: MAX_HITS_PER_TASK + 5 }, () => say('needle'))
    const [r] = searchProject(project(task('a', many)), 'needle')
    expect(r.hits).toHaveLength(MAX_HITS_PER_TASK)
    expect(r.total).toBe(MAX_HITS_PER_TASK + 5)
  })
})

describe('snippet', () => {
  const flat = (text: string, q: string) => snippet(text, parseQuery(q)).map((s) => (s.match ? `[${s.text}]` : s.text)).join('')
  it('marks every term occurrence', () => {
    expect(flat('one two one', 'one')).toBe('[one] two [one]')
  })
  it('handles a match at the very start and end', () => {
    expect(flat('abc', 'abc')).toBe('[abc]')
  })
  it('clips long text around the first match with ellipses', () => {
    const text = 'a'.repeat(200) + 'NEEDLE' + 'b'.repeat(200)
    const out = flat(text, 'needle')
    expect(out).toContain('[NEEDLE]')
    expect(out.startsWith('…')).toBe(true)
    expect(out.endsWith('…')).toBe(true)
    expect(out.length).toBeLessThan(130)
  })
  it('merges overlapping terms and collapses whitespace', () => {
    expect(flat('foobar\n\nbaz', 'foo oba')).toBe('[fooba]r baz')
  })
})

describe('regex mode', () => {
  const p = project(task('a', [say('error 404 at /x'), say('error four'), say('ok')]))
  it('treats the query as a regular expression', () => {
    expect(searchProject(p, 'error \\d+', { regex: true })[0].hits.map((h) => h.index)).toEqual([0])
    expect(searchProject(p, '^ok$', { regex: true })[0].hits.map((h) => h.index)).toEqual([2])
  })
  it('is case-insensitive and highlights the matched text', () => {
    const [r] = searchProject(p, 'ERROR \\w+', { regex: true })
    expect(r.hits[1].segments.find((s) => s.match)?.text).toBe('error four')
  })
  it('finds nothing, without throwing, for an invalid expression', () => {
    expect(searchProject(p, '(unclosed', { regex: true })).toEqual([])
    expect(invalidRegex('(unclosed')).toBe(true)
    expect(invalidRegex('fine+')).toBe(false)
  })
  it('ignores expressions that only match the empty string', () => {
    expect(searchProject(p, 'q*', { regex: true })).toEqual([])
  })
  it('does not apply regex syntax in literal mode', () => {
    expect(searchProject(p, 'error \\d+')).toEqual([])
  })
})

describe('Engage conversations', () => {
  it('searches the current and earlier Engage conversations, labelled by source', () => {
    const t = task('a', [say('main text')], {
      engage: task('e', [say('needle now')]),
      engagements: [task('p', [say('needle before')])],
    })
    const [r] = searchProject(project(t), 'needle')
    expect(r.hits.map((h) => [h.source, h.index])).toEqual([['engage', 0], ['past', 0]])
    expect(r.total).toBe(2)
  })
})
