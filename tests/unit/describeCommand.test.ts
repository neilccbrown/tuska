import { describe, expect, it } from 'vitest'
import { describeCommand } from '../../src/model/describeCommand'

describe('describeCommand', () => {
  it('prefers the description Claude supplied', () => {
    expect(describeCommand('ls', '  List files ')).toBe('List files')
  })
  it('infers from common commands', () => {
    expect(describeCommand('git status')).toBe('Show git status')
    expect(describeCommand('npm run build')).toBe('Build the project')
    expect(describeCommand('npm test')).toBe('Run the tests')
    expect(describeCommand('grep -rn foo src')).toBe('Search for foo in src')
    expect(describeCommand('FOO=1 make deploy')).toBe('Run make deploy')
    expect(describeCommand('mytool --x')).toBe('Run mytool')
  })
  it('chains compound commands', () => {
    expect(describeCommand('cd app && npm ci && npm test')).toBe('Change directory to app, then Install dependencies from the lockfile, then Run the tests')
  })
  it('is empty for an empty command', () => expect(describeCommand('')).toBe(''))
})
