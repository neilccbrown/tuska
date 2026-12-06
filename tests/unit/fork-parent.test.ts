import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../electron/agent', () => ({ resolveBinary: () => undefined }))

import { findForkParent } from '../../electron/github'

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
// ghGet shares answers per request path for a few seconds, so each test uses its own repository name.
const stub = (body: unknown) => { const f = vi.fn(async () => ok(body)); vi.stubGlobal('fetch', f); return f }

describe('findForkParent', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('returns the clone URL of the parent of a fork', async () => {
    const f = stub({ fork: true, parent: { full_name: 'upstream/tool' } })
    expect(await findForkParent('https://github.com/me/forked.git')).toBe('https://github.com/upstream/tool.git')
    expect(String((f.mock.calls[0] as any[])[0])).toContain('/repos/me/forked')
  })

  it('returns undefined for a repository that is not a fork', async () => {
    stub({ fork: false, parent: { full_name: 'x/y' } })
    expect(await findForkParent('https://github.com/me/plain')).toBeUndefined()
  })

  it('returns undefined when the parent is missing or not a usable name', async () => {
    stub({ fork: true })
    expect(await findForkParent('https://github.com/me/noparent')).toBeUndefined()
    stub({ fork: true, parent: { full_name: 42 } })
    expect(await findForkParent('https://github.com/me/badtype')).toBeUndefined()
    stub({ fork: true, parent: { full_name: '../../evil' } })
    expect(await findForkParent('https://github.com/me/evilparent')).toBeUndefined()
  })

  it('does not ask GitHub about a URL that is not a GitHub repository', async () => {
    const f = stub({ fork: true, parent: { full_name: 'a/b' } })
    expect(await findForkParent('https://example.com/me/thing')).toBeUndefined()
    expect(await findForkParent('/some/local/path')).toBeUndefined()
    expect(f).not.toHaveBeenCalled()
  })

  it('lets a failed lookup surface to the caller', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ message: 'Not Found' }) })))
    await expect(findForkParent('https://github.com/me/gone')).rejects.toThrow()
  })
})
