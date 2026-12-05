import { describe, expect, it } from 'vitest'
import { ENGAGE_INSTRUCTIONS, ENGAGE_STARTERS } from '../../src/model/engage'
import { engageInstructions, engagePrompts, starterPrompt } from '../../src/model/settings'

describe('the built-in Engage prompts', () => {
  it('steer towards architecture and how things work, and away from recalling code names', () => {
    expect(ENGAGE_INSTRUCTIONS).toMatch(/architecture/i)
    expect(ENGAGE_INSTRUCTIONS).toMatch(/do not quiz on file names/i)
    for (const s of ENGAGE_STARTERS) {
      expect(s.prompt, s.id).not.toMatch(/\bfile and line\b|line numbers? of/i)
    }
    // Every quiz says outright not to ask for names.
    for (const id of ['quiz-change', 'project']) {
      expect(ENGAGE_STARTERS.find((s) => s.id === id)!.prompt).toMatch(/do not ask me to recall file/i)
    }
  })
  it('has distinct ids and no leftover "mentor" wording', () => {
    expect(new Set(ENGAGE_STARTERS.map((s) => s.id)).size).toBe(ENGAGE_STARTERS.length)
    expect([ENGAGE_INSTRUCTIONS, ...ENGAGE_STARTERS.map((s) => s.prompt)].join('\n')).not.toMatch(/mentor/i)
  })
})

describe('configured Engage prompts', () => {
  it('use the built-in text unless the user has written their own, and treat blank as unset', () => {
    engagePrompts.value = {}
    expect(engageInstructions()).toBe(ENGAGE_INSTRUCTIONS)
    expect(starterPrompt(ENGAGE_STARTERS[0])).toBe(ENGAGE_STARTERS[0].prompt)
    engagePrompts.value = { instructions: '  be brief ', [ENGAGE_STARTERS[0].id]: ' my quiz ', [ENGAGE_STARTERS[1].id]: '   ' }
    expect(engageInstructions()).toBe('be brief')
    expect(starterPrompt(ENGAGE_STARTERS[0])).toBe('my quiz')
    expect(starterPrompt(ENGAGE_STARTERS[1])).toBe(ENGAGE_STARTERS[1].prompt)
    engagePrompts.value = {}
  })
})
