import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveFile, setLeaveSaver, unsavedFile } from '../../src/model/fileEditing'

afterEach(() => { unsavedFile.value = undefined; setLeaveSaver(undefined); vi.restoreAllMocks() })

describe('leaveFile', () => {
  it('lets you leave straight away when nothing is unsaved, without saving or asking', async () => {
    const saver = vi.fn(async () => true)
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    setLeaveSaver(saver)
    expect(await leaveFile()).toBe(true)
    expect(saver).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })
  it('saves unsaved edits and carries on without asking when that works', async () => {
    const saver = vi.fn(async () => true)
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    unsavedFile.value = 'a.ts'
    setLeaveSaver(saver)
    expect(await leaveFile()).toBe(true)
    expect(saver).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
  })
  it('asks before discarding when the save fails, naming the file, and obeys the answer', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    unsavedFile.value = 'src/a.ts'
    setLeaveSaver(async () => false)
    expect(await leaveFile()).toBe(false)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('src/a.ts'))
    confirm.mockReturnValue(true)
    expect(await leaveFile()).toBe(true)
  })
  it('asks when there is unsaved work but no file view is registered to save it', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('window', { confirm })
    unsavedFile.value = 'a.ts'
    expect(await leaveFile()).toBe(true)
    expect(confirm).toHaveBeenCalledOnce()
  })
  it('forgets a saver that was unregistered', async () => {
    const saver = vi.fn(async () => true)
    vi.stubGlobal('window', { confirm: () => false })
    unsavedFile.value = 'a.ts'
    setLeaveSaver(saver)
    setLeaveSaver(undefined)
    expect(await leaveFile()).toBe(false)
    expect(saver).not.toHaveBeenCalled()
  })
})
