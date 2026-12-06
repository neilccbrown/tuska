import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REMEMBER_MS, detectForge, features, forgetHosts, isGitLabHost, parseRemote } from '../../electron/detect'

const reply = (status: number, body: unknown) => ({ status, json: async () => body })
const remote = (url: string) => parseRemote(url)!

describe('isGitLabHost', () => {
  beforeEach(() => { vi.useFakeTimers(); forgetHosts() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('recognises an open instance and one that answers anonymous requests with 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { version: '17.0', revision: 'abc' })))
    expect(await isGitLabHost(remote('https://open.example/g/p'))).toBe(true)
    vi.stubGlobal('fetch', vi.fn(async () => reply(401, { message: '401 Unauthorized' })))
    expect(await isGitLabHost(remote('https://closed.example/g/p'))).toBe(true)
  })

  it('does not take other servers for GitLab', async () => {
    for (const r of [reply(200, { version: '1' }), reply(200, 'html'), reply(404, {}), reply(401, { message: 'nope' }), reply(302, undefined)]) {
      forgetHosts()
      vi.stubGlobal('fetch', vi.fn(async () => r))
      expect(await isGitLabHost(remote('https://other.example/g/p'))).toBe(false)
    }
  })

  it('probes the version endpoint without following redirects', async () => {
    const f = vi.fn(async () => reply(404, {}))
    vi.stubGlobal('fetch', f)
    await isGitLabHost(remote('https://host.example:8443/g/p'))
    const [url, init] = f.mock.calls[0] as any[]
    expect(url).toBe('https://host.example:8443/api/v4/version')
    expect(init.redirect).toBe('manual')
  })

  it('remembers a yes forever and shares one probe between concurrent callers', async () => {
    const f = vi.fn(async () => reply(200, { version: '1', revision: 'r' }))
    vi.stubGlobal('fetch', f)
    const r = remote('https://yes.example/g/p')
    expect(await Promise.all([isGitLabHost(r), isGitLabHost(r)])).toEqual([true, true])
    vi.advanceTimersByTime(365 * 24 * 3600_000)
    expect(await isGitLabHost(r)).toBe(true)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('remembers a no for ten minutes, then asks again', async () => {
    const f = vi.fn(async () => reply(404, {}))
    vi.stubGlobal('fetch', f)
    const r = remote('https://no.example/g/p')
    await isGitLabHost(r)
    vi.advanceTimersByTime(REMEMBER_MS.no - 1000)
    await isGitLabHost(r)
    expect(f).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2000)
    await isGitLabHost(r)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('retries an unreachable host after thirty seconds, and picks up that it is a GitLab by then', async () => {
    const f = vi.fn<() => Promise<any>>(async () => { throw new Error('offline') })
    vi.stubGlobal('fetch', f)
    const r = remote('https://flaky.example/g/p')
    expect(await isGitLabHost(r)).toBe(false)
    vi.advanceTimersByTime(REMEMBER_MS.unreachable - 1000)
    expect(await isGitLabHost(r)).toBe(false)
    expect(f).toHaveBeenCalledTimes(1)
    f.mockImplementation(async () => reply(200, { version: '1', revision: 'r' }))
    vi.advanceTimersByTime(2000)
    expect(await isGitLabHost(r)).toBe(true)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('keeps separate answers for separate hosts, and forgetHosts clears them', async () => {
    const f = vi.fn(async (url: string) => (url.startsWith('https://a.example') ? reply(200, { version: '1', revision: 'r' }) : reply(404, {})))
    vi.stubGlobal('fetch', f)
    expect(await isGitLabHost(remote('https://a.example/g/p'))).toBe(true)
    expect(await isGitLabHost(remote('https://b.example/g/p'))).toBe(false)
    forgetHosts()
    await isGitLabHost(remote('https://a.example/g/p'))
    expect(f).toHaveBeenCalledTimes(3)
  })
})

describe('detectForge', () => {
  const original = features.gitlab
  beforeEach(() => { forgetHosts() })
  afterEach(() => { features.gitlab = original; vi.unstubAllGlobals() })

  it('recognises GitHub whatever the GitLab switch says', async () => {
    features.gitlab = false
    expect(await detectForge('https://github.com/o/r.git')).toBe('github')
    expect(await detectForge('git@github.com:o/r.git')).toBe('github')
  })

  it('sees nothing else while GitLab support is parked, and never probes', async () => {
    features.gitlab = false
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    expect(await detectForge('https://gitlab.com/g/p')).toBeUndefined()
    expect(await detectForge('https://self.example/g/p')).toBeUndefined()
    expect(f).not.toHaveBeenCalled()
  })

  it('recognises gitlab.com by name and a self-hosted GitLab by asking, once the switch is on', async () => {
    features.gitlab = true
    const f = vi.fn(async (url: string) => (url.startsWith('https://self.example') ? reply(200, { version: '1', revision: 'r' }) : reply(404, {})))
    vi.stubGlobal('fetch', f)
    expect(await detectForge('https://gitlab.com/g/p')).toBe('gitlab')
    expect(f).not.toHaveBeenCalled()
    expect(await detectForge('https://self.example/g/sub/p.git')).toBe('gitlab')
    expect(await detectForge('https://plain.example/g/p')).toBeUndefined()
  })

  it('has no answer for local paths, missing URLs or unparseable remotes', async () => {
    features.gitlab = true
    vi.stubGlobal('fetch', vi.fn())
    expect(await detectForge(undefined)).toBeUndefined()
    expect(await detectForge('/local/repo')).toBeUndefined()
    expect(await detectForge('https://self.example/onlyone')).toBeUndefined()
  })
})
