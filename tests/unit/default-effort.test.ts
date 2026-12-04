import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readDefaultEffort } from '../../electron/commands'
import { tmpDir } from './helpers'

const dir = tmpDir('tuska-effort-')
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const write = (text: string) => fs.writeFileSync(path.join(dir, 'settings.json'), text)

describe('readDefaultEffort', () => {
  it('reads effortLevel from the user settings', () => { write('{"effortLevel":"medium"}'); expect(readDefaultEffort(dir)).toBe('medium') })
  it('ignores unknown values, bad JSON and a missing file', () => {
    write('{"effortLevel":"extreme"}'); expect(readDefaultEffort(dir)).toBeUndefined()
    write('{nope'); expect(readDefaultEffort(dir)).toBeUndefined()
    expect(readDefaultEffort(path.join(dir, 'missing'))).toBeUndefined()
  })
})
