import { describe, expect, it } from 'vitest'
import { ciTooltip } from '../../src/model/ciTooltip'

const run = (name: string, branch?: string, status: 'queued' | 'in_progress' = 'in_progress') => ({ name, status, branch })

describe('CI tooltip', () => {
  it('lists running before queued, whatever order they arrived in', () => {
    expect(ciTooltip([run('C', 'main', 'queued'), run('A', 'main'), run('B', 'dev')])).toBe('Running: A @ main, B @ dev\nQueued: C @ main')
  })
  it('puts a branch shared by a whole line at its end, judging each line separately', () => {
    expect(ciTooltip([run('A', 'main'), run('B', 'main'), run('C', 'dev', 'queued'), run('D', 'dev', 'queued')])).toBe('Running: A, B @ main\nQueued: C, D @ dev')
  })
  it('keeps repeated names', () => expect(ciTooltip([run('A', 'main'), run('A', 'main')])).toBe('Running: A, A @ main'))
  it('leaves out an unknown branch', () => {
    expect(ciTooltip([run('A'), run('B')])).toBe('Running: A, B')
    expect(ciTooltip([run('A'), run('B', 'main')])).toBe('Running: A, B @ main')
  })
  it('omits an empty line', () => expect(ciTooltip([run('C', 'main', 'queued')])).toBe('Queued: C @ main'))
  it('is absent with no runs', () => {
    expect(ciTooltip([])).toBeUndefined()
    expect(ciTooltip(undefined)).toBeUndefined()
  })
})
