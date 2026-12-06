import { describe, expect, it } from 'vitest'
import { isBareHelp, matchShortcut, SHORTCUTS, shortcutLabel } from '../../src/model/shortcuts'

const key = (code: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}, k = '') =>
  ({ code, key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })

describe('matchShortcut', () => {
  it('needs Cmd+Shift on a Mac and Ctrl+Shift elsewhere', () => {
    expect(matchShortcut(key('KeyL', { metaKey: true, shiftKey: true }), true)).toBe('focusChat')
    expect(matchShortcut(key('KeyL', { ctrlKey: true, shiftKey: true }), true)).toBeUndefined()
    expect(matchShortcut(key('KeyL', { ctrlKey: true, shiftKey: true }), false)).toBe('focusChat')
    expect(matchShortcut(key('KeyL', { metaKey: true, shiftKey: true }), false)).toBeUndefined()
  })
  it('ignores presses without Shift, or with Alt', () => {
    expect(matchShortcut(key('KeyL', { ctrlKey: true }), false)).toBeUndefined()
    expect(matchShortcut(key('KeyL', { ctrlKey: true, shiftKey: true, altKey: true }), false)).toBeUndefined()
  })
  it('matches by physical key, so a shifted comma (which types "<") still works', () => {
    expect(matchShortcut(key('Comma', { ctrlKey: true, shiftKey: true }, '<'), false)).toBe('settings')
  })
  it('covers every shortcut once', () => {
    expect(new Set(SHORTCUTS.map((s) => s.code)).size).toBe(SHORTCUTS.length)
    for (const s of SHORTCUTS) expect(matchShortcut(key(s.code, { ctrlKey: true, shiftKey: true }), false)).toBe(s.id)
  })
  it('shows keys for the platform', () => {
    expect(shortcutLabel(SHORTCUTS[0], true)).toBe('⌘⇧L')
    expect(shortcutLabel(SHORTCUTS[0], false)).toBe('Ctrl+Shift+L')
  })
  it('treats a bare "?" as help, but not with Cmd or Ctrl', () => {
    expect(isBareHelp(key('Slash', { shiftKey: true }, '?'))).toBe(true)
    expect(isBareHelp(key('Slash', { ctrlKey: true }, '?'))).toBe(false)
  })
})
