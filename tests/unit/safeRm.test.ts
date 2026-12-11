import { describe, it, expect, vi, afterEach } from 'vitest'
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
  // Like git's object files. Windows will not delete a read-only file, elsewhere a read-only folder keeps its contents.
  it('deletes read-only files and folders, without changing anything a link points to', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-linked-'))
    fs.writeFileSync(path.join(outside, 'kept'), 'x', { mode: 0o444 })
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
    fs.mkdirSync(path.join(d, 'objects'))
    fs.writeFileSync(path.join(d, 'objects', 'pack'), 'x', { mode: 0o444 })
    fs.symlinkSync(outside, path.join(d, 'objects', 'link'), 'junction') // the type matters only on Windows
    fs.chmodSync(path.join(d, 'objects'), 0o555)
    safeRm(d)
    expect(fs.existsSync(d)).toBe(false)
    expect(fs.statSync(path.join(outside, 'kept')).mode & 0o200).toBe(0) // still read-only
    safeRm(outside)
  })
  // Electron's fs opens *.asar files as archives and then cannot delete them (EPERM), e.g. node_modules/electron's
  // default_app.asar. Plain Node cannot show that failure, so check the switch that avoids it.
  describe('asar handling', () => {
    const proc = process as NodeJS.Process & { noAsar?: boolean }
    afterEach(() => { vi.restoreAllMocks(); delete proc.noAsar })

    it('deletes .asar files as plain files, then restores the previous setting', () => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
      fs.writeFileSync(path.join(d, 'default_app.asar'), 'x')
      const seen: unknown[] = []
      const real = fs.rmSync
      vi.spyOn(fs, 'rmSync').mockImplementation(((...a: Parameters<typeof fs.rmSync>) => { seen.push(proc.noAsar); return real(...a) }) as typeof fs.rmSync)
      proc.noAsar = false
      safeRm(d)
      expect(seen).toEqual([true])
      expect(proc.noAsar).toBe(false)
      expect(fs.existsSync(d)).toBe(false)
    })
    it('restores the setting even when the delete fails', () => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
      vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('EPERM') })
      expect(() => safeRm(d)).toThrow(/EPERM/)
      expect(proc.noAsar).toBeUndefined()
      vi.restoreAllMocks()
      safeRm(d)
    })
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
    fs.symlinkSync(outside, path.join(d, 'link'), 'junction') // the type matters only on Windows, where a junction needs no privilege
    expect(() => safeRm(path.join(d, 'link', 'child'))).toThrow(/Refusing/)
    safeRm(path.join(d, 'link')) // removes the link only
    expect(fs.existsSync(outside)).toBe(true)
    fs.rmSync(outside, { recursive: true }); safeRm(d)
  })
})

describe('audit log and guarded writes', () => {
  it('records deletions and refusals, and refuses writes outside the allowed folders', async () => {
    const { setAuditLog, safeWrite, safeRename } = await import('../../electron/safeRm')
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'saferm-'))
    setAuditLog(path.join(d, 'audit.log'))
    const f = path.join(d, 'f'); fs.writeFileSync(f, 'x')
    safeRm(f)
    expect(() => safeRm(os.homedir())).toThrow()
    expect(() => safeWrite(path.join(os.homedir(), '.saferm-nope'), 'x')).toThrow(/Refusing/)
    expect(() => safeRename(path.join(d, 'a'), path.join(os.homedir(), '.saferm-nope'))).toThrow(/Refusing/)
    const log = fs.readFileSync(path.join(d, 'audit.log'), 'utf8')
    expect(log).toMatch(/ok delete .*[\\/]f\n/)
    expect(log).toMatch(/refused delete /)
    expect(log).toMatch(/refused write /)
    safeRm(d)
  })
})

describe('allowFile', () => {
  it('allows exactly that file and not its neighbours', async () => {
    const { allowFile, safeWrite } = await import('../../electron/safeRm')
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.saferm-allow-'))
    const f = path.join(dir, 'restart')
    allowFile(f)
    safeWrite(f, 'x')
    expect(() => safeWrite(path.join(dir, 'other'), 'x')).toThrow(/Refusing/)
    fs.rmSync(dir, { recursive: true })
  })
})
