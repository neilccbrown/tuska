import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Call = { cmd: string; args: string[]; opts: any }
let calls: Call[] = []
/** Commands that fail to start, as if the program were not installed. */
let missing = new Set<string>()
let unref = 0

vi.mock('node:child_process', () => ({
  spawn: (cmd: string, args: string[], opts: any) => {
    calls.push({ cmd, args, opts })
    const child = new EventEmitter() as any
    child.unref = () => { unref++ }
    setImmediate(() => (missing.has(cmd) ? child.emit('error', new Error(`spawn ${cmd} ENOENT`)) : child.emit('spawn')))
    return child
  },
}))

const { expandTerminalCommand, openFile, openFolder, openTerminal, quotePath } = await import('../../electron/tools')

beforeEach(() => { calls = []; missing = new Set(); unref = 0 })

describe('terminal command', () => {
  it('quotes paths for the shell', () => {
    expect(quotePath("/a b/it's", 'darwin')).toBe(`'/a b/it'\\''s'`)
    expect(quotePath('C:\\a b', 'win32')).toBe('"C:\\a b"')
  })
  it('strips double quotes from Windows paths rather than letting them end the quoting', () => {
    expect(quotePath('C:\\a"b', 'win32')).toBe('"C:\\ab"')
  })
  it('replaces every {path} and leaves other text alone', () => {
    expect(expandTerminalCommand('open -a iTerm {path}', '/x y', 'darwin')).toBe("open -a iTerm '/x y'")
    expect(expandTerminalCommand('alacritty', '/x', 'linux')).toBe('alacritty')
    expect(expandTerminalCommand('a {path} b {path}', '/x', 'linux')).toBe("a '/x' b '/x'")
  })
  it('does not treat $& or $1 in the folder name as replacement patterns', () => {
    expect(expandTerminalCommand('t {path}', '/a$&b$1', 'linux')).toBe("t '/a$&b$1'")
  })
})

describe('openFolder', () => {
  it.each([
    ['darwin', 'open'],
    ['win32', 'explorer.exe'],
    ['linux', 'xdg-open'],
  ] as const)('uses the file manager launcher on %s', async (platform, cmd) => {
    await openFolder('/work/t1', platform)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ cmd, args: ['/work/t1'] })
    expect(calls[0].opts).toMatchObject({ detached: true, stdio: 'ignore' })
    expect(unref).toBe(1) // must not keep the app alive
  })
  it('rejects when the launcher cannot be started', async () => {
    missing.add('xdg-open')
    await expect(openFolder('/work/t1', 'linux')).rejects.toThrow(/ENOENT/)
  })
})

describe('openFile', () => {
  it.each([
    ['darwin', 'open'],
    ['win32', 'explorer.exe'],
    ['linux', 'xdg-open'],
  ] as const)('hands the file to the default program on %s', async (platform, cmd) => {
    await openFile('/work/t1/logo.png', platform)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ cmd, args: ['/work/t1/logo.png'] })
    expect(calls[0].opts).toMatchObject({ detached: true, stdio: 'ignore' })
    expect(unref).toBe(1)
  })
  it('rejects when the launcher cannot be started', async () => {
    missing.add('xdg-open')
    await expect(openFile('/work/t1/logo.png', 'linux')).rejects.toThrow(/ENOENT/)
  })
})

describe('openTerminal', () => {
  it('runs the configured command in a shell, in the folder, with {path} quoted', async () => {
    await openTerminal('/my work/t1', 'open -a iTerm {path}', 'darwin')
    expect(calls).toHaveLength(1)
    expect(calls[0].cmd).toBe("open -a iTerm '/my work/t1'")
    expect(calls[0].args).toEqual([])
    expect(calls[0].opts).toMatchObject({ cwd: '/my work/t1', shell: true })
  })
  it('runs a configured command without {path} as it is, in the folder', async () => {
    await openTerminal('/work/t1', 'alacritty', 'linux')
    expect(calls[0]).toMatchObject({ cmd: 'alacritty', args: [] })
    expect(calls[0].opts).toMatchObject({ cwd: '/work/t1', shell: true })
  })
  it('trims the configured command, and treats a blank one as unset', async () => {
    await openTerminal('/work/t1', '  kitty  ', 'linux')
    expect(calls[0].cmd).toBe('kitty')
    calls = []
    await openTerminal('/work/t1', '   ', 'darwin')
    expect(calls[0]).toMatchObject({ cmd: 'open', args: ['-a', 'Terminal', '/work/t1'] })
  })
  it('reports a failing configured command instead of falling back to another terminal', async () => {
    missing.add('nonesuch {path}'.replace('{path}', "'/work/t1'"))
    await expect(openTerminal('/work/t1', 'nonesuch {path}', 'linux')).rejects.toThrow(/ENOENT/)
    expect(calls).toHaveLength(1)
  })
  it('opens Terminal on macOS and a console window on Windows by default', async () => {
    await openTerminal('/work/t1', undefined, 'darwin')
    expect(calls[0]).toMatchObject({ cmd: 'open', args: ['-a', 'Terminal', '/work/t1'] })
    calls = []
    await openTerminal('C:\\work', undefined, 'win32')
    expect(calls[0]).toMatchObject({ cmd: 'cmd.exe', args: ['/c', 'start', '', 'cmd.exe'] })
    expect(calls[0].opts.cwd).toBe('C:\\work')
  })
  it('on Linux tries each terminal in turn until one starts', async () => {
    missing.add('x-terminal-emulator').add('gnome-terminal')
    await openTerminal('/work/t1', undefined, 'linux')
    expect(calls.map((c) => c.cmd)).toEqual(['x-terminal-emulator', 'gnome-terminal', 'konsole'])
    expect(calls[2].args).toEqual(['--workdir', '/work/t1'])
  })
  it('on Linux says where to configure one when none can be started', async () => {
    for (const c of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm']) missing.add(c)
    await expect(openTerminal('/work/t1', undefined, 'linux')).rejects.toThrow(/No terminal found.*Settings > Tools.*ENOENT/)
    expect(calls).toHaveLength(5)
  })
})
