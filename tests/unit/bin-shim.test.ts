import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { command, shimTarget } from '../../electron/bin'
import { tmpDir } from './helpers'

describe('Windows .cmd launchers', () => {
  const dir = tmpDir('tuska-shim-')
  const shim = (name: string, ...lines: string[]) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, lines.join('\r\n'))
    return file
  }
  const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')

  it('finds the script npm wraps, and runs it with the node beside the launcher', () => {
    const cmd = shim('codex.cmd', '@ECHO off', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ')', 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*')
    expect(shimTarget(cmd)).toBe(script)
    const node = shim('node.exe')
    expect(command(cmd, ['a\nb'])).toEqual([node, [script, 'a\nb']])
    fs.rmSync(node)
  })

  it('starts a wrapped program directly', () => {
    const cmd = shim('claude.cmd', '"%dp0%\\node_modules\\x\\claude.exe"   %*')
    expect(command(cmd, ['-p'])).toEqual([path.join(dir, 'node_modules', 'x', 'claude.exe'), ['-p']])
  })

  it('reads the pnpm form, which goes up a folder', () => {
    const cmd = shim('pi.cmd', '@IF EXIST "%~dp0\\node.exe" (', '  "%~dp0\\node.exe"  "%~dp0\\..\\pi\\cli.js" %*', ')')
    expect(shimTarget(cmd)).toBe(path.join(dir, '..', 'pi', 'cli.js'))
  })

  it('says so for a batch file it cannot read through, and leaves other programs alone', () => {
    expect(() => command(shim('own.cmd', '@echo off', 'claude.exe %*'), [])).toThrow('does not recognise')
    expect(command('/usr/bin/claude', ['-p'])).toEqual(['/usr/bin/claude', ['-p']])
    expect(command(path.join(dir, 'absent.cmd'), [])).toEqual([path.join(dir, 'absent.cmd'), []])
  })

  it('runs a bare script with node on Windows, and leaves it alone elsewhere', () => {
    const [prog, args] = command('/x/fake-claude.mjs', ['-p'])
    if (process.platform === 'win32') expect([path.basename(prog).toLowerCase().startsWith('node'), args]).toEqual([true, ['/x/fake-claude.mjs', '-p']])
    else expect([prog, args]).toEqual(['/x/fake-claude.mjs', ['-p']])
  })
})
