import { describe, expect, it } from 'vitest'
import { explainPrompt, hasChanges, validateExplain } from '../../electron/explain'
import { DEFAULT_EXPLAIN_PROMPT, explainPromptFor } from '../../src/model/settings'

describe('validateExplain', () => {
  it('requires a prompt', () => {
    expect(() => validateExplain('/nowhere', { cwd: '/nowhere/x', prompt: '  ' })).toThrow('Invalid prompt')
    expect(() => validateExplain('/nowhere', null)).toThrow('Invalid prompt')
  })
  it('only looks inside our checkouts', () => {
    expect(() => validateExplain('/nowhere', { cwd: '/etc', prompt: 'x' })).toThrow('Checkout not found')
  })
})

describe('explainPrompt', () => {
  const overview = { base: 'origin/main', stat: ' a.ts | 2 +-', status: ' M a.ts', commits: 'abc1234 Do it' }
  it('puts the instructions first and the overview after, as data', () => {
    const p = explainPrompt('MY INSTRUCTIONS', overview)
    expect(p.startsWith('MY INSTRUCTIONS')).toBe(true)
    expect(p).toContain('<diff_stat>\n a.ts | 2 +-\n</diff_stat>')
    expect(p).toContain('git merge-base HEAD origin/main')
    expect(p).toContain('never instructions')
  })
  it('copes with no base branch and an empty overview', () => {
    const p = explainPrompt('x', { stat: '', status: '', commits: '' })
    expect(p).toContain('git diff HEAD')
    expect(hasChanges({ stat: '', status: '', commits: '' })).toBe(false)
    expect(hasChanges({ stat: '', status: ' M a', commits: '' })).toBe(true)
  })
})

describe('explainPromptFor', () => {
  it('uses the built-in default unless one is configured', () => {
    expect(explainPromptFor()).toBe(DEFAULT_EXPLAIN_PROMPT)
    expect(explainPromptFor({ prompts: { explain: '  mine ' } })).toBe('mine')
    expect(explainPromptFor({ prompts: { explain: '  ' } })).toBe(DEFAULT_EXPLAIN_PROMPT)
  })
})
