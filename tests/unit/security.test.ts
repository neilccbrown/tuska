import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isAllowedGitUrl } from '../../electron/gitUrl'
import { isTrustedFrameUrl, isTrustedSender } from '../../electron/ipcguard'
import { saveState } from '../../electron/state'
import { parseGitHubRepo } from '../../electron/github'
import { tmpDir } from './helpers'

describe('isAllowedGitUrl', () => {
  it.each([
    'https://github.com/a/b.git', 'https://user@example.com:8443/a/b', 'ssh://git@github.com/a/b.git',
    'ssh://git@host:2222/a/b', 'git@github.com:a/b.git', 'deploy_user@git.example.org:team/repo', 'ssh://git@[::1]/a/b',
  ])('allows %s', (u) => expect(isAllowedGitUrl(u, {})).toBe(true))

  it.each([
    '', '-c', '--upload-pack=evil', 'has space', 'https://a/b c', 'https://a/b\nc',
    '/etc', '/tmp/repo', '../repo', 'file:///tmp/repo', 'git://github.com/a/b', 'http://github.com/a/b',
    'ext::sh -c id', 'ext::sh%20-c%20id', 'fd::3', 'ftp://example.com/a',
    'ssh://-oProxyCommand=id/a', 'ssh://-oProxyCommand=touch%20x@host/a', 'https://-evil/a', '-oProxyCommand=id@host:a',
    'git@-evil:a/b', 'git@host://a', 'git@:a/b', 'https://', 'ssh://',
  ])('refuses %j', (u) => expect(isAllowedGitUrl(u, {})).toBe(false))

  it('allows local repositories only when explicitly switched on (the tests do)', () => {
    expect(isAllowedGitUrl('file:///tmp/repo', { TUSKA_ALLOW_LOCAL_GIT: '1' })).toBe(true)
    expect(isAllowedGitUrl('/tmp/repo', { TUSKA_ALLOW_LOCAL_GIT: '1' })).toBe(true)
    expect(isAllowedGitUrl('ext::sh -c id', { TUSKA_ALLOW_LOCAL_GIT: '1' })).toBe(false)
    expect(isAllowedGitUrl('-c', { TUSKA_ALLOW_LOCAL_GIT: '1' })).toBe(false)
  })
})

describe('GitHub path building', () => {
  it.each([
    'https://github.com/../x', 'https://github.com/x/..', 'https://github.com/./x', 'https://github.com/x/.',
    'git@github.com:../x.git', 'git@github.com:x/...git',
  ])('refuses the dot-segment URL %s', (u) => expect(parseGitHubRepo(u)).toBeUndefined())
  it('still accepts names that merely contain or start with dots', () => {
    expect(parseGitHubRepo('https://github.com/a/.github')).toEqual({ owner: 'a', repo: '.github' })
    expect(parseGitHubRepo('https://github.com/a/b.c')).toEqual({ owner: 'a', repo: 'b.c' })
  })
})

describe('saveState permissions', () => {
  it.skipIf(process.platform === 'win32')('writes a private file in a private new directory, even over a loose leftover', () => {
    const dir = path.join(tmpDir(), 'data')
    const f = path.join(dir, 'state.json')
    saveState(f, '{"a":1}')
    expect(fs.statSync(f).mode & 0o777).toBe(0o600)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)

    fs.writeFileSync(f + '.tmp', 'old', { mode: 0o666 })
    fs.chmodSync(f + '.tmp', 0o666)
    saveState(f, '{"a":2}')
    expect(fs.statSync(f).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(f, 'utf8')).toBe('{"a":2}')
  })
})

describe('IPC sender check', () => {
  const index = path.resolve('/app/dist/index.html')
  const file = pathToFileURL(index).href // has a drive letter on Windows
  it('trusts only the built index.html (any hash or query)', () => {
    expect(isTrustedFrameUrl(file, index)).toBe(true)
    expect(isTrustedFrameUrl(`${file}#/x?y=1`, index)).toBe(true)
    for (const u of ['file:///app/dist/other.html', 'file:///etc/passwd', 'https://evil.example/', 'about:blank', 'data:text/html,hi', '', undefined, 'not a url'])
      expect(isTrustedFrameUrl(u, index)).toBe(false)
  })
  it('in dev trusts only the dev server origin', () => {
    expect(isTrustedFrameUrl('http://127.0.0.1:5173/', index, 'http://127.0.0.1:5173')).toBe(true)
    for (const u of ['http://127.0.0.1:5174/', 'http://localhost:5173/', 'https://127.0.0.1:5173/', file])
      expect(isTrustedFrameUrl(u, index, 'http://127.0.0.1:5173')).toBe(false)
  })
  it('requires the top-level frame, and refuses a missing sender frame', () => {
    const main = { url: file }
    expect(isTrustedSender({ sender: { mainFrame: main }, senderFrame: main }, index)).toBe(true)
    expect(isTrustedSender({ sender: { mainFrame: main }, senderFrame: { url: file } }, index)).toBe(false) // an iframe on the same URL
    expect(isTrustedSender({ sender: { mainFrame: main }, senderFrame: null }, index)).toBe(false)
    expect(isTrustedSender({ sender: { mainFrame: main } }, index)).toBe(false)
    const evil = { url: 'https://evil.example/' }
    expect(isTrustedSender({ sender: { mainFrame: evil }, senderFrame: evil }, index)).toBe(false)
  })
})
