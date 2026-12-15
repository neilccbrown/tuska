import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSaveScheduler, onlyDraftsChanged } from '../../src/model/saveScheduler'

describe('save scheduler', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const make = () => {
    const save = vi.fn()
    const s = createSaveScheduler(() => { s.cancel(); save() }, { delay: () => 400 })
    return { s, save }
  }

  it('saves an ordinary change after the delay, and later changes join it', () => {
    const { s, save } = make()
    s.changed(false); vi.advanceTimersByTime(300); s.changed(false); vi.advanceTimersByTime(100)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('waits for a pause in typing', () => {
    const { s, save } = make()
    for (let i = 0; i < 5; i++) { s.changed(true); vi.advanceTimersByTime(500) }
    expect(save).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('saves at the maximum wait however long the typing goes on', () => {
    const { s, save } = make()
    for (let i = 0; i < 10; i++) { s.changed(true); vi.advanceTimersByTime(400) }
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('brings the save forward when an ordinary change arrives during typing', () => {
    const { s, save } = make()
    s.changed(true); vi.advanceTimersByTime(200); s.changed(false)
    vi.advanceTimersByTime(400)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('flushes a waiting save', () => {
    const { s, save } = make()
    s.changed(true); s.flush(); s.flush()
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe('onlyDraftsChanged', () => {
  const task = (draft: string, n = 1) => JSON.stringify({ id: 't', draft, messages: n, engage: { draft: 'x' } })
  it('is true when only a draft differs', () => {
    expect(onlyDraftsChanged(['p', task('a')], ['p', task('ab "q"')])).toBe(true)
  })
  it('is false when anything else differs, or nothing does', () => {
    expect(onlyDraftsChanged(['p', task('a', 2)], ['p', task('b', 1)])).toBe(false)
    expect(onlyDraftsChanged(['p', task('a')], ['p', task('a')])).toBe(false)
    expect(onlyDraftsChanged(['p', task('a')], undefined)).toBe(false)
  })
})
