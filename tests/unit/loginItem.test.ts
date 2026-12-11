import { describe, expect, it } from 'vitest'
import { reopenAtSignIn } from '../../electron/loginItem'

const make = (platform: NodeJS.Platform, packaged = true) => {
  const calls: boolean[] = []
  return { calls, item: reopenAtSignIn({ setLoginItemSettings: (s) => calls.push(s.openAtLogin) }, { platform, packaged }) }
}

describe('reopening at sign-in (Windows)', () => {
  it('registers when the app starts', () => {
    const { calls, item } = make('win32')
    item.started()
    expect(calls).toEqual([true])
  })
  it('unregisters on a deliberate quit, so it does not come back', () => {
    const { calls, item } = make('win32')
    item.started(); item.quitting()
    expect(calls).toEqual([true, false])
  })
  it('stays registered when the system is shutting down or restarting, so it comes back', () => {
    const { calls, item } = make('win32')
    item.started(); item.sessionEnded(); item.quitting()
    expect(calls).toEqual([true])
  })
  it('still unregisters on a quit if the session-end was never seen', () => {
    const { calls, item } = make('win32')
    item.started(); item.quitting(); item.quitting() // a second before-quit round is harmless
    expect(calls).toEqual([true, false, false])
  })
  it('does nothing on macOS or Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const { calls, item } = make(platform)
      item.started(); item.quitting()
      expect(calls).toEqual([])
    }
  })
  it('does nothing in a development run, which is not the installed app', () => {
    const { calls, item } = make('win32', false)
    item.started(); item.quitting()
    expect(calls).toEqual([])
  })
})
