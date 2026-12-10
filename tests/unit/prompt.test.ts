import { describe, expect, it } from 'vitest'
import { appendedSystemPrompt, APPENDED_SYSTEM_PROMPT, DEFAULT_VERIFICATION } from '../../electron/prompts'
import { systemPromptFor } from '../../electron/backends/prompt'
import { extractEffortEstimate, extractTaskMeta, splitVerification } from '../../src/model/events'

// The UI parses the agent's replies by these exact formats, so the instruction must keep asking for them.
describe('appended system prompt', () => {
  it('asks for the Verification section', () => {
    expect(APPENDED_SYSTEM_PROMPT).toContain('## Verification')
  })
  it('can leave the Verification section out, or use the user\'s own wording, and still asks for task-meta', () => {
    const off = appendedSystemPrompt(false, false)
    expect(off).not.toContain('Verification')
    expect(off).toContain('<task-meta>')
    const custom = appendedSystemPrompt(false, 'Add a "## Verification" section with one line.')
    expect(custom).toContain('with one line')
    expect(custom).not.toContain('Only when the final reply')
  })
  it('uses the built-in Verification wording by default, and keeps its heading', () => {
    expect(appendedSystemPrompt(false)).toBe(appendedSystemPrompt(false, undefined))
    expect(appendedSystemPrompt(false)).toContain(DEFAULT_VERIFICATION)
    expect(DEFAULT_VERIFICATION).toContain('"## Verification"')
    expect(appendedSystemPrompt(false, '   ')).toContain(DEFAULT_VERIFICATION) // blank custom text falls back
  })
  it('sends the Verification choice through systemPromptFor', () => {
    const base = { cwd: '/x', sessionId: 's', resume: false, prompt: 'p' }
    expect(systemPromptFor({ ...base })).toContain(DEFAULT_VERIFICATION)
    expect(systemPromptFor({ ...base, verification: false })).not.toContain('Verification')
    const custom = systemPromptFor({ ...base, verification: 'Be brief under "## Verification".' })
    expect(custom).toContain('Be brief under')
    expect(custom).not.toContain(DEFAULT_VERIFICATION)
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
