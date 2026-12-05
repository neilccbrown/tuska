import { beforeEach, describe, expect, it } from 'vitest'
import { aiDefaults, aiFor, claudeDefaultModel, defaultModelLabel } from '../../src/model/settings'

beforeEach(() => { aiDefaults.value = { model: '', effort: '' }; claudeDefaultModel.value = '' })

describe('aiFor', () => {
  it('uses the central default unless the project overrides that field', () => {
    aiDefaults.value = { model: 'sonnet', effort: 'low' }
    expect(aiFor({})).toEqual({ model: 'sonnet', effort: 'low' })
    expect(aiFor({ ai: { model: 'opus' } })).toEqual({ model: 'opus', effort: 'low' })
  })
  it('lets a project override back to Claude\'s own default with an empty value', () => {
    aiDefaults.value = { model: 'sonnet', effort: 'low' }
    expect(aiFor({ ai: { model: '', effort: '' } })).toEqual({ model: '', effort: '' })
  })
  it('ignores unknown saved values', () => {
    expect(aiFor({ ai: { model: 'gpt-9' } }).model).toBe('')
  })
})

describe('defaultModelLabel', () => {
  it('names the model once one has run without a choice', () => {
    expect(defaultModelLabel()).toBe('Default')
    claudeDefaultModel.value = 'claude-opus-5-5'
    expect(defaultModelLabel()).toBe('Default (claude-opus-5-5)')
  })
})

describe('defaultEffortLabel', () => {
  it('names the effort once one has run without a choice', async () => {
    const { claudeDefaultEffort, defaultEffortLabel } = await import('../../src/model/settings')
    claudeDefaultEffort.value = ''
    expect(defaultEffortLabel()).toBe('Default')
    claudeDefaultEffort.value = 'medium'
    expect(defaultEffortLabel()).toBe('Default (medium)')
  })
})

describe('central coding agent', () => {
  it('is used unless the project chooses its own', async () => {
    const { defaultHarness, harnessFor } = await import('../../src/model/settings')
    defaultHarness.value = 'codex'
    expect(harnessFor({})).toBe('codex')
    expect(harnessFor({ harness: 'copilot' })).toBe('copilot')
    defaultHarness.value = 'claude'
  })
})
