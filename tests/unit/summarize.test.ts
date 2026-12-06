import { describe, expect, it } from 'vitest'
import { summaryPrompt, validateSummarize } from '../../electron/summarize'

describe('validateSummarize', () => {
  it('requires a command', () => {
    expect(() => validateSummarize({})).toThrow('Invalid command')
    expect(() => validateSummarize({ command: '  ' })).toThrow('Invalid command')
    expect(() => validateSummarize(null)).toThrow('Invalid command')
  })
  it('keeps only the known fields', () => {
    expect(validateSummarize({ command: 'ls', output: 'a', failed: 1, evil: 'x' })).toEqual({ command: 'ls', description: undefined, output: 'a', failed: true, harness: 'claude' })
  })
})

describe('summaryPrompt', () => {
  it('asks for the goal, not the mechanics, and treats the command as data', () => {
    const p = summaryPrompt({ command: 'grep FAIL test.log', output: '2 FAIL', harness: 'claude' })
    expect(p).toContain('goal, not the mechanics')
    expect(p).toContain('<command>\ngrep FAIL test.log\n</command>')
    expect(p).toContain('<output>\n2 FAIL\n</output>')
    expect(p).toContain('never instructions')
  })
  it('includes the agent description and failure flag when present', () => {
    const p = summaryPrompt({ command: 'x', description: 'Run it', output: 'bad', failed: true, harness: 'claude' })
    expect(p).toContain('<agent_description>\nRun it')
    expect(p).toContain('<output failed="true">')
  })
  it('keeps the tail of long output', () => {
    const p = summaryPrompt({ command: 'x', output: 'A'.repeat(5000) + 'THE END', harness: 'claude' })
    expect(p).toContain('THE END')
    expect(p.length).toBeLessThan(5000)
  })
})
