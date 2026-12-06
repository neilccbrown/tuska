import { describe, expect, it } from 'vitest'
import { appendedSystemPrompt, APPENDED_SYSTEM_PROMPT } from '../../electron/prompts'
import { systemPromptFor } from '../../electron/backends/prompt'
import { extractEffortEstimate, extractTaskMeta, splitVerification } from '../../src/model/events'

// The UI parses the agent's replies by these exact formats, so the instruction must keep asking for them.
describe('appended system prompt', () => {
  it('asks for the Verification section', () => {
    expect(APPENDED_SYSTEM_PROMPT).toContain('## Verification')
  })
  it('asks for a task-meta block with all three states and the title/description fields', () => {
    expect(APPENDED_SYSTEM_PROMPT).toContain('<task-meta>')
    for (const word of ['resolved', 'needs-input', 'incomplete', '"title"', '"description"']) expect(APPENDED_SYSTEM_PROMPT).toContain(word)
  })
  it('asks for an effort-estimate line first, in a form the parser accepts', () => {
    const example = /<effort-estimate>.*<\/effort-estimate>/.exec(APPENDED_SYSTEM_PROMPT)![0]
    expect(extractEffortEstimate(example)).toMatchObject({ text: '', estimate: { duration: 'short' } })
    for (const word of ['short', 'medium', 'long']) expect(APPENDED_SYSTEM_PROMPT).toContain(`"${word}"`)
  })
  it('its own example block is something the parser accepts', () => {
    const example = /<task-meta>.*<\/task-meta>/.exec(APPENDED_SYSTEM_PROMPT)![0]
    const { meta, text } = extractTaskMeta(example)
    expect(text).toBe('')
    expect(meta).toMatchObject({ state: 'resolved' })
    expect(meta?.title).toBeTruthy()
  })
  it('a reply shaped as instructed splits into answer, verification and meta', () => {
    const reply = 'Fixed it.\n\n## Verification\nRan the tests.\n\n<task-meta>{"state":"resolved"}</task-meta>'
    const { text, meta } = extractTaskMeta(reply)
    expect(meta?.state).toBe('resolved')
    expect(splitVerification(text)).toEqual({ body: 'Fixed it.', verification: 'Ran the tests.' })
  })
})

describe('the title and description are asked for only until the task has them', () => {
  it('asks for them while the task is unnamed, with an example that has them', () => {
    const p = appendedSystemPrompt(false)
    expect(p).toContain('Include both in this reply')
    expect(p).toMatch(/<task-meta>.*"title".*<\/task-meta>/)
    expect(p).not.toContain('already has a title')
  })
  it('tells the agent to leave them out once the task has them, with an example that has none', () => {
    const p = appendedSystemPrompt(true)
    expect(p).toContain('already has a title')
    expect(p).not.toMatch(/<task-meta>.*"title".*<\/task-meta>/)
    expect(extractTaskMeta(/<task-meta>.*<\/task-meta>/.exec(p)![0]).meta).toEqual({ state: 'resolved', title: undefined, description: undefined })
  })
  it('does not ask a read-only session (Engage, progress check) to name the task', () => {
    const base = { cwd: '/x', sessionId: 's', resume: false, prompt: 'p' }
    expect(systemPromptFor({ ...base })).toContain('Include both in this reply')
    expect(systemPromptFor({ ...base, named: true })).toContain('already has a title')
    expect(systemPromptFor({ ...base, readOnly: true })).toContain('already has a title')
  })
})
