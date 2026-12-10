import { beforeEach, describe, expect, it, vi } from 'vitest'

const ghGet = vi.fn()
const ghPost = vi.fn()
const glGet = vi.fn()
const glPost = vi.fn()
vi.mock('../../electron/gitlab', async (orig) => ({ ...(await orig<typeof import('../../electron/gitlab')>()), glGet: (...a: unknown[]) => glGet(...a), glPost: (...a: unknown[]) => glPost(...a) }))
vi.mock('../../electron/github', async (orig) => ({ ...(await orig<typeof import('../../electron/github')>()), ghGet: (...a: unknown[]) => ghGet(...a), ghPost: (...a: unknown[]) => ghPost(...a) }))

import { createDraftReview, diffLines, diffMap, gitlabPosition, mapGitLabMergeRequests, parseMergeRequestUrl, githubPullSearchQuery, listPullRequests, mapGitHubPulls, parsePullUrl, placeComments, reviewBody, validateReviewComments } from '../../electron/pulls'

const item = (n: number, over: Record<string, unknown> = {}) => ({
  number: n, title: `PR ${n}`, html_url: `https://github.com/o/r/pull/${n}`, state: 'open', user: { login: 'ann' }, assignees: [], labels: [], updated_at: '2026-01-01T00:00:00Z', comments: 1, pull_request: {}, ...over,
})

describe('githubPullSearchQuery', () => {
  it('searches one repo\'s pull requests, by state', () => {
    expect(githubPullSearchQuery('o', 'r', 'open', '')).toBe('repo:o/r is:pr is:open')
    expect(githubPullSearchQuery('o', 'r', 'all', 'cache')).toBe('repo:o/r is:pr cache')
  })
  it('does not let typed qualifiers widen the search', () => {
    expect(githubPullSearchQuery('o', 'r', 'open', 'repo:x/y is:issue in:title bug')).toBe('repo:o/r is:pr is:open bug')
  })
})

describe('mapGitHubPulls', () => {
  it('marks pull requests assigned to the signed-in user (case-insensitively) and lists the others\' assignees', () => {
    const [mine, theirs, none] = mapGitHubPulls({ items: [item(1, { assignees: [{ login: 'Bob' }, { login: 'cy' }] }), item(2, { assignees: [{ login: 'cy' }] }), item(3)] }, 'bob')
    expect(mine).toMatchObject({ assignedToMe: true, assignees: ['Bob', 'cy'] })
    expect(theirs).toMatchObject({ assignedToMe: false, assignees: ['cy'] })
    expect(none).toMatchObject({ assignedToMe: false, assignees: [] })
  })
  it('marks nothing as assigned to you when the user is unknown', () => {
    expect(mapGitHubPulls({ items: [item(1, { assignees: [{ login: 'bob' }] })] })[0].assignedToMe).toBe(false)
  })
  it('tells open, closed, merged and draft apart', () => {
    const p = mapGitHubPulls({ items: [item(1), item(2, { state: 'closed' }), item(3, { state: 'closed', pull_request: { merged_at: '2026-01-02T00:00:00Z' } }), item(4, { draft: true })] })
    expect(p.map((x) => x.state)).toEqual(['open', 'closed', 'merged', 'open'])
    expect(p.map((x) => x.draft)).toEqual([false, false, false, true])
  })
  it('skips malformed entries and non-https links, and rejects a non-search answer', () => {
    expect(mapGitHubPulls({ items: [null, { number: 'x' }, item(1, { html_url: 'javascript:alert(1)' }), item(2)] }).map((x) => x.id)).toEqual(['2'])
    expect(() => mapGitHubPulls({})).toThrow(/Unexpected response/)
  })
})

describe('listPullRequests', () => {
  beforeEach(() => {
    ghGet.mockReset()
    ghGet.mockImplementation(async (path: string, _q: unknown, via?: { gh: boolean }) => {
      if (via) via.gh = true
      return path === 'user' ? { login: 'bob' } : { total_count: 45, items: [item(1, { assignees: [{ login: 'bob' }] })] }
    })
  })
  it('lists a GitHub repo\'s pull requests with the viewer and paging', async () => {
    const r = await listPullRequests({ repoUrl: 'https://github.com/o/r.git', page: 1 })
    expect(r).toMatchObject({ forge: 'github', project: 'o/r', viewer: 'bob', hasMore: true, authenticated: true })
    expect(r.pulls[0].assignedToMe).toBe(true)
    expect(ghGet).toHaveBeenCalledWith('search/issues', expect.objectContaining({ q: 'repo:o/r is:pr is:open', page: '1' }), expect.anything())
    expect((await listPullRequests({ repoUrl: 'https://github.com/o/r', page: 2 })).hasMore).toBe(false)
  })
  it('still lists them when the user cannot be looked up', async () => {
    ghGet.mockImplementation(async (path: string) => { if (path === 'user') throw new Error('401'); return { total_count: 1, items: [item(1)] } })
    const r = await listPullRequests({ repoUrl: 'https://github.com/o/r' })
    expect(r.viewer).toBeUndefined()
    expect(r.pulls).toHaveLength(1)
  })
  it('does not trust a login from an anonymous request', async () => {
    ghGet.mockImplementation(async (path: string) => (path === 'user' ? { login: 'bob' } : { total_count: 1, items: [item(1, { assignees: [{ login: 'bob' }] })] }))
    const r = await listPullRequests({ repoUrl: 'https://github.com/o/r' })
    expect(r.viewer).toBeUndefined()
    expect(r.pulls[0].assignedToMe).toBe(false)
  })
  it('rejects bad requests and repositories that are on neither forge', async () => {
    await expect(listPullRequests({})).rejects.toThrow(/No repository URL/)
    await expect(listPullRequests({ repoUrl: 'https://github.com/o/r', state: 'x' })).rejects.toThrow(/Bad pull request state/)
    await expect(listPullRequests({ repoUrl: 'https://github.com/o/r', page: 0 })).rejects.toThrow(/Bad page/)
    await expect(listPullRequests({ repoUrl: '/home/me/repo' })).rejects.toThrow(/only supported for GitHub and GitLab/)
  })
})

const PATCH = ['@@ -10,4 +10,5 @@ fn', ' keep', '-gone', '+new1', '+new2', ' tail', '@@ -50,2 +51,2 @@', ' a', '-b', '\\ No newline at end of file', '+c'].join('\n')

describe('diffLines', () => {
  it('lists the lines of each side that a comment can be attached to, context on both', () => {
    const { left, right } = diffLines(PATCH)
    expect([...left]).toEqual([10, 11, 12, 50, 51])
    expect([...right]).toEqual([10, 11, 12, 13, 51, 52])
  })
  it('is empty without a hunk', () => {
    const { left, right } = diffLines('Binary files differ')
    expect(left.size + right.size).toBe(0)
  })
})

describe('parsePullUrl', () => {
  it('accepts a GitHub pull request address, with or without a trailing page', () => {
    expect(parsePullUrl('https://github.com/o/r/pull/12')).toEqual({ owner: 'o', repo: 'r', number: 12, url: 'https://github.com/o/r/pull/12' })
    expect(parsePullUrl('https://github.com/o/r/pull/12/files#diff-1')?.url).toBe('https://github.com/o/r/pull/12')
  })
  it('rejects anything else', () => {
    for (const u of ['https://github.com/o/r/issues/12', 'https://gitlab.com/o/r/pull/12', 'http://github.com/o/r/pull/12', 'https://github.com/o/../pull/1', 'https://github.com/o/r/pull/x', 7, undefined]) expect(parsePullUrl(u)).toBeUndefined()
  })
})

describe('validateReviewComments', () => {
  it('normalises good comments', () => {
    expect(validateReviewComments([{ path: ' a.ts ', line: 3, body: 'x' }])).toEqual([{ path: 'a.ts', line: 3, side: 'RIGHT', body: 'x' }])
  })
  it.each([
    [{ path: '', line: 1, body: 'x' }, /file path/], [{ path: 'a', line: 0, body: 'x' }, /line number/], [{ path: 'a', line: 1.5, body: 'x' }, /line number/],
    [{ path: 'a', line: 1, side: 'UP', body: 'x' }, /side/], [{ path: 'a', line: 1, body: ' ' }, /empty/], [null, /file path/],
  ])('rejects %j', (c, why) => { expect(() => validateReviewComments([c])).toThrow(why) })
  it('rejects a non-list and too many comments', () => {
    expect(() => validateReviewComments('x')).toThrow(/No comments/)
    expect(() => validateReviewComments(Array.from({ length: 101 }, () => ({ path: 'a', line: 1, body: 'x' })))).toThrow(/Too many/)
  })
})

describe('placeComments and reviewBody', () => {
  const files = new Map([['a.ts', diffLines(PATCH)]])
  const c = (path: string, line: number, side: 'LEFT' | 'RIGHT' = 'RIGHT') => ({ path, line, side, body: `on ${path}:${line}` })
  it('keeps comments on diff lines and sets aside those elsewhere (other file, other line, wrong side)', () => {
    const { placed, unplaced } = placeComments([c('a.ts', 12), c('a.ts', 13, 'LEFT'), c('a.ts', 99), c('z.ts', 1), c('a.ts', 11, 'LEFT')], files)
    expect(placed.map((x) => `${x.line}${x.side}`)).toEqual(['12RIGHT', '11LEFT'])
    expect(unplaced.map((x) => `${x.path}:${x.line}`)).toEqual(['a.ts:13', 'a.ts:99', 'z.ts:1'])
  })
  it('puts the summary first, then the comments that could not be attached', () => {
    expect(reviewBody('Summary.', [])).toBe('Summary.')
    expect(reviewBody('', [c('z.ts', 1)])).toBe('Comments that could not be attached to a line of the diff:\n\n- `z.ts:1`: on z.ts:1')
  })
})

describe('createDraftReview', () => {
  const url = 'https://github.com/o/r/pull/5'
  beforeEach(() => {
    ghGet.mockReset(); ghPost.mockReset()
    ghGet.mockResolvedValue([{ filename: 'a.ts', patch: PATCH }, { filename: 'img.png' }])
    ghPost.mockResolvedValue({ html_url: 'https://github.com/o/r/pull/5#pullrequestreview-1' })
  })
  it('files a pending review (no event), attaching what is in the diff and moving the rest into the text', async () => {
    const r = await createDraftReview({ url, summary: 'Overall.', comments: [{ path: 'a.ts', line: 12, body: 'In diff' }, { path: 'a.ts', line: 99, body: 'Off diff' }] })
    expect(r).toEqual({ pageUrl: `${url}/files`, reviewUrl: 'https://github.com/o/r/pull/5#pullrequestreview-1', placed: 1, unplaced: 1 })
    const [path, body] = ghPost.mock.calls[0]
    expect(path).toBe('repos/o/r/pulls/5/reviews')
    expect(body).not.toHaveProperty('event') // an "event" would submit it for everyone to see
    expect(body.comments).toEqual([{ path: 'a.ts', line: 12, side: 'RIGHT', body: 'In diff' }])
    expect(body.body).toBe('Overall.\n\nComments that could not be attached to a line of the diff:\n\n- `a.ts:99`: Off diff')
  })
  it('reads every page of changed files', async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}.ts`, patch: PATCH }))
    ghGet.mockResolvedValueOnce(page).mockResolvedValueOnce([{ filename: 'last.ts', patch: PATCH }])
    const r = await createDraftReview({ url, comments: [{ path: 'last.ts', line: 12, body: 'x' }] })
    expect(r.placed).toBe(1)
    expect(ghGet).toHaveBeenCalledTimes(2)
  })
  it('explains an existing pending review, and passes other failures on', async () => {
    ghPost.mockRejectedValueOnce(new Error('{"message":"User can only have one pending review per pull request"}'))
    await expect(createDraftReview({ url, summary: 's', comments: [] })).rejects.toThrow(/already have a pending review/)
    ghPost.mockRejectedValueOnce(new Error('You are not signed in to `gh`'))
    await expect(createDraftReview({ url, summary: 's', comments: [] })).rejects.toThrow(/not signed in/)
  })
  it('refuses a bad address, bad comments, or nothing to file, without calling GitHub', async () => {
    await expect(createDraftReview({ url: 'https://github.com/o/r/issues/5', comments: [] })).rejects.toThrow(/merge request address/)
    await expect(createDraftReview({ url, comments: [{ path: 'a', line: 0, body: 'x' }] })).rejects.toThrow(/line number/)
    await expect(createDraftReview({ url, comments: [] })).rejects.toThrow(/Nothing to file/)
    await expect(createDraftReview({ url, summary: 5, comments: [] })).rejects.toThrow(/Bad summary/)
    expect(ghPost).not.toHaveBeenCalled()
  })
  it('does not trust a review link that is not https', async () => {
    ghPost.mockResolvedValueOnce({ html_url: 'javascript:alert(1)' })
    expect((await createDraftReview({ url, summary: 's' })).reviewUrl).toBeUndefined()
  })
})

const mr = (n: number, over: Record<string, unknown> = {}) => ({
  iid: n, title: `MR ${n}`, web_url: `https://gitlab.com/g/s/p/-/merge_requests/${n}`, state: 'opened', author: { username: 'ann' }, assignees: [], labels: [], updated_at: '2026-01-01T00:00:00Z', user_notes_count: 2, ...over,
})

describe('mapGitLabMergeRequests', () => {
  it('uses !numbers, maps the states, drafts and labels, and marks those assigned to the signed-in user', () => {
    const [a, b, c, d] = mapGitLabMergeRequests([
      mr(1, { assignees: [{ username: 'Bob' }], draft: true, labels: [{ name: 'bug', color: '#d73a4a' }, 'plain'] }),
      mr(2, { state: 'merged' }), mr(3, { state: 'closed' }), mr(4, { state: 'locked', work_in_progress: true }),
    ], 'bob')
    expect(a).toMatchObject({ key: '!1', forge: 'gitlab', state: 'open', draft: true, assignedToMe: true, assignees: ['Bob'], author: 'ann', comments: 2, labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'plain', color: undefined }] })
    expect([b.state, c.state, d.state]).toEqual(['merged', 'closed', 'closed'])
    expect(d.draft).toBe(true)
    expect(b.assignedToMe).toBe(false)
  })
  it('skips malformed entries and non-https links, and rejects a non-list', () => {
    expect(mapGitLabMergeRequests([null, { iid: 'x' }, mr(1, { web_url: 'javascript:alert(1)' }), mr(2)]).map((x) => x.id)).toEqual(['2'])
    expect(() => mapGitLabMergeRequests({})).toThrow(/Unexpected response/)
  })
})

describe('listPullRequests on GitLab', () => {
  beforeEach(() => {
    glGet.mockReset()
    glGet.mockImplementation(async (_r: unknown, path: string, _q: unknown, via?: { auth: boolean }) => {
      if (via) via.auth = true
      return path === 'user' ? { username: 'bob' } : Array.from({ length: 30 }, (_, i) => mr(i + 1, i ? {} : { assignees: [{ username: 'bob' }] }))
    })
  })
  it('lists merge requests newest first with the viewer, and offers another page when this one is full', async () => {
    const r = await listPullRequests({ repoUrl: 'https://gitlab.com/g/s/p.git', state: 'open', search: ' cache ' })
    expect(r).toMatchObject({ forge: 'gitlab', forgeName: 'GitLab', project: 'g/s/p', viewer: 'bob', hasMore: true, authenticated: true })
    expect(r.signInHost).toBeUndefined()
    expect(r.pulls[0].assignedToMe).toBe(true)
    expect(glGet).toHaveBeenCalledWith(expect.objectContaining({ base: 'https://gitlab.com' }), 'projects/g%2Fs%2Fp/merge_requests', expect.objectContaining({ state: 'opened', order_by: 'updated_at', search: 'cache', page: '1' }), expect.anything())
  })
  it('passes the other states through', async () => {
    await listPullRequests({ repoUrl: 'https://gitlab.com/g/p', state: 'closed' })
    await listPullRequests({ repoUrl: 'https://gitlab.com/g/p', state: 'all' })
    expect(glGet.mock.calls.filter((c) => c[1].endsWith('merge_requests')).map((c) => c[2].state)).toEqual(['closed', 'all'])
  })
  it('offers a sign-in when answered anonymously, and does not trust a username then', async () => {
    glGet.mockImplementation(async (_r: unknown, path: string) => (path === 'user' ? { username: 'bob' } : [mr(1, { assignees: [{ username: 'bob' }] })]))
    const r = await listPullRequests({ repoUrl: 'https://gitlab.com/g/p' })
    expect(r).toMatchObject({ authenticated: false, signInHost: 'https://gitlab.com', hasMore: false })
    expect(r.viewer).toBeUndefined()
    expect(r.pulls[0].assignedToMe).toBe(false)
  })
  it('lists them even when the user cannot be looked up', async () => {
    glGet.mockImplementation(async (_r: unknown, path: string, _q: unknown, via?: { auth: boolean }) => { if (path === 'user') throw new Error('401'); if (via) via.auth = true; return [mr(1)] })
    expect((await listPullRequests({ repoUrl: 'https://gitlab.com/g/p' })).pulls).toHaveLength(1)
  })
})

describe('GitLab positions', () => {
  const file = { oldPath: 'old/a.ts', map: diffMap(PATCH) }
  const refs = { base_sha: 'b', start_sha: 's', head_sha: 'h' }
  const c = (line: number, side: 'LEFT' | 'RIGHT') => ({ path: 'a.ts', line, side, body: 'x' })
  it('pairs unchanged lines across the two sides, and leaves added and removed ones unpaired', () => {
    const { left, right } = diffMap(PATCH)
    expect(right.get(11)).toBeUndefined() // added
    expect(right.has(11)).toBe(true)
    expect(right.get(13)).toBe(12) // "tail": old 12, new 13
    expect(left.get(12)).toBe(13)
    expect(left.has(11) && left.get(11) === undefined).toBe(true) // removed
  })
  it('gives an added line only a new line, a removed one only an old line, and an unchanged one both', () => {
    expect(gitlabPosition(c(11, 'RIGHT'), file, refs)).toEqual({ position_type: 'text', ...refs, old_path: 'old/a.ts', new_path: 'a.ts', new_line: 11 })
    expect(gitlabPosition(c(11, 'LEFT'), file, refs)).toEqual({ position_type: 'text', ...refs, old_path: 'old/a.ts', new_path: 'a.ts', old_line: 11 })
    expect(gitlabPosition(c(13, 'RIGHT'), file, refs)).toMatchObject({ new_line: 13, old_line: 12 })
    expect(gitlabPosition(c(12, 'LEFT'), file, refs)).toMatchObject({ old_line: 12, new_line: 13 })
  })
})

describe('parseMergeRequestUrl', () => {
  it('accepts a merge request address in a nested group, with or without a trailing page', () => {
    expect(parseMergeRequestUrl('https://gitlab.com/g/s/p/-/merge_requests/7')).toEqual({ remote: { base: 'https://gitlab.com', host: 'gitlab.com', path: 'g/s/p' }, number: 7, url: 'https://gitlab.com/g/s/p/-/merge_requests/7' })
    expect(parseMergeRequestUrl('https://git.example.org:8443/g/p/-/merge_requests/7/diffs#x')?.url).toBe('https://git.example.org:8443/g/p/-/merge_requests/7')
  })
  it('rejects anything else', () => {
    for (const u of ['https://gitlab.com/g/p/-/issues/7', 'https://gitlab.com/g/p/merge_requests/7', 'https://gitlab.com/g/p/-/merge_requests/x', 'ftp://gitlab.com/g/p/-/merge_requests/7', 'https://gitlab.com/../p/-/merge_requests/7', undefined, 3]) expect(parseMergeRequestUrl(u)).toBeUndefined()
  })
})

describe('createDraftReview on GitLab', () => {
  const url = 'https://gitlab.com/g/p/-/merge_requests/7'
  const api = 'projects/g%2Fp/merge_requests/7'
  beforeEach(() => {
    glGet.mockReset(); glPost.mockReset()
    glGet.mockImplementation(async (_r: unknown, path: string) => {
      if (path === `${api}/diffs`) return [{ old_path: 'old.ts', new_path: 'a.ts', diff: PATCH }, { old_path: 'x', new_path: 'x' }]
      if (path === `${api}/versions`) return [{ base_commit_sha: 'b', start_commit_sha: 's', head_commit_sha: 'h' }, { head_commit_sha: 'older' }]
      throw new Error(`unexpected ${path}`)
    })
    glPost.mockResolvedValue({ id: 1 })
  })
  it('creates one draft note per comment on the diff (so nothing is published), then one overall note', async () => {
    const r = await createDraftReview({ url, summary: 'Overall.', comments: [{ path: 'a.ts', line: 11, body: 'Added' }, { path: 'a.ts', line: 99, body: 'Off diff' }] })
    expect(r).toEqual({ pageUrl: `${url}/diffs`, placed: 1, unplaced: 1 })
    expect(glPost.mock.calls.map((c) => c[1])).toEqual([`${api}/draft_notes`, `${api}/draft_notes`])
    expect(glPost.mock.calls[0][0]).toMatchObject({ host: 'gitlab.com' })
    expect(glPost.mock.calls[0][2]).toEqual({ note: 'Added', position: { position_type: 'text', base_sha: 'b', start_sha: 's', head_sha: 'h', old_path: 'old.ts', new_path: 'a.ts', new_line: 11 } })
    expect(glPost.mock.calls[1][2]).toEqual({ note: 'Overall.\n\nComments that could not be attached to a line of the diff:\n\n- `a.ts:99`: Off diff' })
  })
  it('files no overall note when there is nothing to say in it', async () => {
    await createDraftReview({ url, comments: [{ path: 'a.ts', line: 11, body: 'Added' }] })
    expect(glPost).toHaveBeenCalledTimes(1)
  })
  it('falls back to the older changes endpoint', async () => {
    glGet.mockImplementation(async (_r: unknown, path: string) => {
      if (path === `${api}/diffs`) throw new Error('404 Not Found')
      if (path === `${api}/changes`) return { changes: [{ old_path: 'a.ts', new_path: 'a.ts', diff: PATCH }] }
      return [{ base_commit_sha: 'b', start_commit_sha: 's', head_commit_sha: 'h' }]
    })
    expect((await createDraftReview({ url, comments: [{ path: 'a.ts', line: 11, body: 'x' }] })).placed).toBe(1)
  })
  it('stops at once, creating nothing, when the first comment is refused (not signed in, no access)', async () => {
    glPost.mockRejectedValue(new Error('You are not signed in to `glab`'))
    await expect(createDraftReview({ url, summary: 's', comments: [{ path: 'a.ts', line: 11, body: 'x' }, { path: 'a.ts', line: 12, body: 'y' }] })).rejects.toThrow(/not signed in/)
    expect(glPost).toHaveBeenCalledTimes(1)
  })
  it('moves a later refused comment into the overall note', async () => {
    glPost.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('bad position')).mockResolvedValueOnce({})
    const r = await createDraftReview({ url, summary: 's', comments: [{ path: 'a.ts', line: 11, body: 'ok' }, { path: 'a.ts', line: 12, body: 'refused' }] })
    expect(r).toEqual({ pageUrl: `${url}/diffs`, placed: 1, unplaced: 1 })
    expect(glPost.mock.calls[2][2].note).toContain('`a.ts:12`: refused')
  })
  it('says what was created when only the overall note fails', async () => {
    glPost.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'))
    await expect(createDraftReview({ url, summary: 's', comments: [{ path: 'a.ts', line: 11, body: 'ok' }] })).rejects.toThrow(/1 draft comments were created, but the overall comment could not be: boom/)
  })
  it('refuses a version list it cannot use', async () => {
    glGet.mockImplementation(async (_r: unknown, path: string) => (path.endsWith('/diffs') ? [] : []))
    await expect(createDraftReview({ url, summary: 's' })).rejects.toThrow(/Unexpected response/)
    expect(glPost).not.toHaveBeenCalled()
  })
})
