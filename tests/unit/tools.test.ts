import { describe, expect, it } from 'vitest'
import { expandTerminalCommand, quotePath } from '../../electron/tools'

describe('terminal command', () => {
  it('quotes paths for the shell', () => {
    expect(quotePath("/a b/it's", 'darwin')).toBe(`'/a b/it'\\''s'`)
    expect(quotePath('C:\\a b', 'win32')).toBe('"C:\\a b"')
  })
  it('replaces every {path} and leaves other text alone', () => {
    expect(expandTerminalCommand('open -a iTerm {path}', '/x y', 'darwin')).toBe("open -a iTerm '/x y'")
    expect(expandTerminalCommand('alacritty', '/x', 'linux')).toBe('alacritty')
  })
})
