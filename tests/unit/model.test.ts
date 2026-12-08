import { describe, expect, it } from 'vitest'
import { costTooltip, formatUsd, taskCost } from '../../src/model/cost'
import { displayFor } from '../../src/model/display'
import { githubWebUrl, isRemoteUrl, isValidGitUrl, projectNameFromUrl } from '../../src/model/git'
import { groupTranscript } from '../../src/model/transcript'
import type { ChatMessage } from '../../src/model/types'
import { makeTask } from './helpers'

const tool = (id: string, name = 'Bash', status: 'ok' | 'error' | 'running' = 'ok'): ChatMessage => ({ kind: 'tool', id, name, input: {}, status })
const text = (kind: 'user' | 'assistant' | 'verification'): ChatMessage => ({ kind, text: 't' })

describe('git URL helpers', () => {
  it.each(['https://github.com/o/r.git', 'http://host/o/r', 'ssh://git@host/o/r.git', 'git@github.com:o/r.git', 'file:///tmp/some/repo'])('accepts %s', (u) => {
    expect(isValidGitUrl(u)).toBe(true)
  })
  it.each(['', 'not a url', 'https://github.com', '-oProxyCommand=evil', 'file://relative/path', 'ftp://x/y'])('rejects %j', (u) => {
    expect(isValidGitUrl(u)).toBe(false)
  })
  it('derives project names', () => {
    expect(projectNameFromUrl('https://github.com/o/Strype.git')).toBe('Strype')
    expect(projectNameFromUrl('git@github.com:o/repo.git')).toBe('repo')
    expect(projectNameFromUrl('https://x/y/')).toBe('y')
  })
  it.each([
    'https://github.com/o/r.git', 'git@github.com:o/r', 'https://gitlab.com/g/sub/p.git', 'git@git.example.org:g/sub/p.git', 'ssh://git@git.example.org:2222/g/p.git', 'http://git.local/a/b',
  ])('treats %s as a server remote that may have status', (u) => expect(isRemoteUrl(u)).toBe(true))
  it.each([undefined, '', 'file:///tmp/repo', '/tmp/repo', 'https://github.com', 'https://github.com/onlyone', 'not a url'])('treats %j as having no status', (u) => expect(isRemoteUrl(u)).toBe(false))
})

describe('cost', () => {
  const task = makeTask({ messages: [
    { kind: 'summary', ok: true, durationMs: 1, costUsd: 0.1, totalCostUsd: 0.1, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, turns: 1, denials: [] },
    { kind: 'summary', ok: true, durationMs: 1, costUsd: 0.2, totalCostUsd: 0.3, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, turns: 1, denials: [] },
  ] })
  it('sums per-prompt costs and tokens', () => {
    const c = taskCost(task)
    expect(c.usd).toBeCloseTo(0.3)
    expect(c.prompts).toBe(2)
    expect(c.tokens).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 })
  })
  it('formats money and tooltips', () => {
    expect(formatUsd(0)).toBe('$0'); expect(formatUsd(0.0064)).toBe('$0.0064'); expect(formatUsd(0.123)).toBe('$0.12')
    expect(costTooltip(taskCost(task))).toMatch(/2 prompts[\s\S]*20 tokens/)
  })
  it('has no prompts for a fresh task', () => expect(taskCost(makeTask()).prompts).toBe(0))
})

describe('transcript grouping', () => {
  it('groups runs of tool calls and leaves other items alone', () => {
    const g = groupTranscript([text('user'), tool('a'), tool('b'), tool('c'), text('assistant'), tool('d'), text('verification')])
    expect(g.map((x) => x.kind + (x.kind === 'tools' ? x.entries.length : ''))).toEqual(['single', 'tools3', 'single', 'tools1', 'single'])
  })
  it('keeps a group key stable as tool calls are appended, so open/closed state survives', () => {
    const before = groupTranscript([text('user'), tool('a')])
    const after = groupTranscript([text('user'), tool('a'), tool('b')])
    expect(after[1].key).toBe(before[1].key)
  })
  it('handles an empty transcript', () => expect(groupTranscript([])).toEqual([]))
})

describe('display config', () => {
  it('folds tool calls by default, including failed ones, and folds the session line', () => {
    expect(displayFor(tool('a', 'Bash'))).toBe('collapsed')
    expect(displayFor(tool('a', 'Bash', 'error'))).toBe('collapsed')
    expect(displayFor({ kind: 'session', model: 'm', toolCount: 1, cwd: '/' })).toBe('collapsed')
    expect(displayFor(tool('a', 'ToolSearch'))).toBe('collapsed')
  })
  it('shows conversation text and verification', () => {
    for (const k of ['user', 'assistant', 'verification'] as const) expect(displayFor(text(k))).toBe('shown')
  })
})

describe('githubWebUrl', () => {
  it('gives the repository page for every way of writing a GitHub remote', () => {
    for (const url of [
      'https://github.com/o/r', 'https://github.com/o/r.git', 'https://github.com/o/r/', ' http://GitHub.com/o/r.git ',
      'git@github.com:o/r.git', 'ssh://git@github.com/o/r.git', 'git://github.com/o/r.git',
    ]) expect(githubWebUrl(url), url).toBe('https://github.com/o/r')
    expect(githubWebUrl('https://github.com/o/r.js.git')).toBe('https://github.com/o/r.js')
  })
  it('drops credentials', () => {
    expect(githubWebUrl('https://user:secret@github.com/o/r.git')).toBe('https://github.com/o/r')
  })
  it('gives nothing for other hosts, local paths and malformed addresses', () => {
    for (const url of [
      undefined, '', 'file:///tmp/r', 'https://gitlab.com/o/r.git', 'https://github.com.evil.example/o/r',
      'https://evil.example/github.com/o/r', 'https://github.com/o', 'https://github.com/o/r/tree/main', 'https://github.com/../r',
    ]) expect(githubWebUrl(url), String(url)).toBeUndefined()
  })
})
