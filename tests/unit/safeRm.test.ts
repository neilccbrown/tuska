import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRm } from '../../electron/safeRm'

describe('safeRm', () => {
  it('deletes inside the temp folder', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
    fs.writeFileSync(path.join(d, 'a'), 'x')
    safeRm(d)
    expect(fs.existsSync(d)).toBe(false)
  })
  it('refuses paths outside the allowed folders, relative paths, and the roots themselves', () => {
    expect(() => safeRm(os.homedir())).toThrow(/Refusing/)
    expect(() => safeRm('/')).toThrow(/Refusing/)
    expect(() => safeRm('relative/dir')).toThrow(/Refusing/)
    expect(() => safeRm(os.tmpdir())).toThrow(/Refusing/)
    expect(() => safeRm(path.join(os.tmpdir(), '..', 'etc'))).toThrow(/Refusing/)
  })
  it('does not follow a symlink out of the temp folder', () => {
    const outside = fs.mkdtempSync(path.join(os.homedir(), '.saferm-outside-'))
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
    fs.symlinkSync(outside, path.join(d, 'link'))
    expect(() => safeRm(path.join(d, 'link', 'child'))).toThrow(/Refusing/)
    safeRm(path.join(d, 'link')) // removes the link only
    expect(fs.existsSync(outside)).toBe(true)
    fs.rmSync(outside, { recursive: true }); safeRm(d)
  })
})
