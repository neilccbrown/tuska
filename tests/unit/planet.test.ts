import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { changeOrigin, cloneRepo, refreshProjectPlanet, detachFromPlanet, discardPlanet, removeCheckout, getRepoState, probeRepo, repairSatellite, validateCheckout } from '../../electron/agent'
import { configureSatelliteRemotes, ensurePlanet, fetchFromPlanet, refreshPlanetIfStale, MAX_CONTENT_MATCHES, searchPlanetContent, isInsidePlanets, planetHealthy, planetPath, PLANETS_DIR } from '../../electron/planet'
import { git, makeRepo, tmpDir } from './helpers'

const made: string[] = []
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

/** A fresh upstream repository and an empty checkouts root for each test. */
let origin: string, root: string, url: string
beforeEach(() => {
  origin = makeRepo(); root = tmpDir('tuska-planet-'); url = `file://${origin}`
  made.push(origin, root)
})

const out = (cwd: string, cmd: string) => git(cwd, cmd).toString().trim()
const branch = (cwd: string) => out(cwd, 'branch --show-current')
const commitUpstream = (name: string) => { fs.writeFileSync(path.join(origin, name), name); git(origin, 'add -A'); git(origin, `commit -qm ${name}`) }
const planetDirs = () => fs.readdirSync(path.join(root, PLANETS_DIR))

describe('creating checkouts from a shared planet', () => {
  it('builds a hidden bare planet on first use, and a satellite that borrows its history', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)

    expect(planetDirs()).toHaveLength(1)
    expect(out(planet, 'rev-parse --is-bare-repository')).toBe('true') // no working files, so nothing to edit by accident
    expect(fs.existsSync(path.join(sat, 'README.md'))).toBe(true)
    expect(out(sat, 'rev-list --count HEAD')).toBe(out(origin, 'rev-list --count HEAD'))
    // The satellite's history is the planet's, reached through a path in a text file:
    expect(path.normalize(fs.readFileSync(path.join(sat, '.git/objects/info/alternates'), 'utf8').trim())).toBe(path.join(planet, 'objects'))
    expect(out(sat, 'count-objects -v')).toMatch(/^count: 0$/m) // nothing stored locally yet
  })

  it('sends pulls and pushes to the real remote, never to the planet', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)
    expect(out(sat, 'remote get-url origin')).toBe(url)

    // Push: a branch made in the satellite lands in the real remote and not the planet.
    git(sat, 'checkout -q -b pushed-branch'); fs.writeFileSync(path.join(sat, 'p.txt'), 'p'); git(sat, 'add -A'); git(sat, 'commit -qm p')
    git(sat, 'push -q origin pushed-branch')
    expect(out(origin, 'branch --list pushed-branch')).toContain('pushed-branch')
    expect(out(planet, 'branch --list pushed-branch')).toBe('')

    // Pull: a new upstream commit is fetched straight from the remote into the satellite; the planet is untouched.
    commitUpstream('upstream-news.txt')
    const planetTip = out(planet, `rev-parse ${branch(origin)}`)
    git(sat, 'fetch -q origin')
    expect(out(sat, `rev-parse origin/${branch(origin)}`)).toBe(out(origin, 'rev-parse HEAD'))
    expect(out(planet, `rev-parse ${branch(origin)}`)).toBe(planetTip) // the planet only moves when we refresh it
  })

  it('refreshes the planet for the next task, which therefore starts up to date', async () => {
    const first = await cloneRepo(root, 't1', url)
    commitUpstream('new-upstream-file.txt')
    const second = await cloneRepo(root, 't2', url)

    expect(planetDirs()).toHaveLength(1) // reused, not rebuilt
    expect(fs.existsSync(path.join(second, 'new-upstream-file.txt'))).toBe(true)
    expect(fs.existsSync(path.join(first, 'new-upstream-file.txt'))).toBe(false) // the first checkout is left exactly as it was
  })

  it('keeps satellites independent: one task’s commits and stash do not show up in another', async () => {
    const a = await cloneRepo(root, 'ta', url)
    const b = await cloneRepo(root, 'tb', url)
    fs.writeFileSync(path.join(a, 'work.txt'), 'w'); git(a, 'add -A'); git(a, 'commit -qm work')
    fs.appendFileSync(path.join(a, 'README.md'), 'edit\n'); git(a, 'stash -q')

    expect(await getRepoState(a)).toMatchObject({ uncommitted: 0, unpushed: 1, stashes: 1, head: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(await getRepoState(b)).toMatchObject({ uncommitted: 0, unpushed: 0, stashes: 0, head: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(out(b, 'branch --list')).not.toContain('work')
  })

  it('stores what an agent commits in the satellite itself, not in the planet', async () => {
    const sat = await cloneRepo(root, 't1', url)
    fs.writeFileSync(path.join(sat, 'mine.txt'), 'mine'); git(sat, 'add -A'); git(sat, 'commit -qm mine')
    const sha = out(sat, 'rev-parse HEAD')
    expect(() => git(planetPath(root, url), `cat-file -e ${sha}`)).toThrow()
  })

  it('survives several tasks being created at the same moment', async () => {
    const dirs = await Promise.all(['c1', 'c2', 'c3', 'c4'].map((id) => cloneRepo(root, id, url)))
    expect(dirs.every((d) => fs.existsSync(path.join(d, 'README.md')))).toBe(true)
    expect(planetDirs()).toHaveLength(1)
    expect(await planetHealthy(planetPath(root, url))).toBe(true)
  })

  it('reports progress, including a plain-language line for the one-time setup', async () => {
    const lines: string[] = []
    await cloneRepo(root, 't1', url, (l) => lines.push(l))
    expect(lines.some((l) => /Setting up shared history/.test(l))).toBe(true)
    expect(lines).toContain('Cloning satellite from local planet copy')
    const again: string[] = []
    await cloneRepo(root, 't2', url, (l) => again.push(l))
    expect(again.some((l) => /Setting up shared history/.test(l))).toBe(false)
    expect(again).toContain('Updating shared history')
  })

  it('keeps projects with the same repository name apart', () => {
    const a = planetPath(root, 'https://github.com/alice/app.git'), b = planetPath(root, 'https://github.com/bob/app.git')
    expect(a).not.toBe(b)
    expect(planetPath(root, 'https://github.com/alice/app')).toBe(a)   // spelling variants share one planet
    expect(planetPath(root, 'https://github.com/alice/app.git/')).toBe(a)
  })
})

describe('failures leave nothing half-built', () => {
  it('a failed first clone leaves no planet and no checkout', async () => {
    await expect(cloneRepo(root, 'bad', 'file:///nonexistent/repo')).rejects.toThrow(/fatal:/)
    expect(fs.existsSync(path.join(root, PLANETS_DIR)) ? planetDirs() : []).toEqual([])
    expect(fs.existsSync(path.join(root, 'repo', 'bad'))).toBe(false)
  })

  it('starts a task from the last known state when the remote cannot be reached', async () => {
    await cloneRepo(root, 't1', url)
    fs.renameSync(origin, `${origin}.away`); made.push(`${origin}.away`)
    const lines: string[] = []
    const sat = await cloneRepo(root, 't2', url, (l) => lines.push(l))
    expect(fs.existsSync(path.join(sat, 'README.md'))).toBe(true)
    expect(lines.some((l) => /Could not update shared history/.test(l))).toBe(true)
  })
})

describe('safeguards for the shared history', () => {
  it('configures the planet never to discard anything', async () => {
    await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)
    const cfg = (k: string) => out(planet, `config --get ${k}`)
    expect(cfg('core.logAllRefUpdates')).toBe('always')
    expect(cfg('gc.auto')).toBe('0')
    expect(cfg('gc.pruneExpire')).toBe('never')
    expect(cfg('gc.reflogExpire')).toBe('never')
    expect(cfg('gc.reflogExpireUnreachable')).toBe('never')
    expect(cfg('maintenance.auto')).toBe('false')
  })

  it('re-applies the protection to a planet that lost it', async () => {
    await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)
    git(planet, 'config gc.pruneExpire now'); git(planet, 'config --unset core.logAllRefUpdates')
    await ensurePlanet(root, url)
    expect(out(planet, 'config --get gc.pruneExpire')).toBe('never')
    expect(out(planet, 'config --get core.logAllRefUpdates')).toBe('always')
  })

  describe('when upstream rewrites or deletes a branch that a task is still using', () => {
    async function scenario() {
      git(origin, 'checkout -q -b feature'); commitUpstream('feature.txt'); git(origin, 'checkout -q -')
      const sat = await cloneRepo(root, 't1', url)
      git(sat, 'checkout -q -b mine origin/feature')
      const tip = out(sat, 'rev-parse mine')
      // Upstream force-pushes over the branch (the old tip is now on no branch), and the planet follows.
      git(origin, 'checkout -q feature'); git(origin, 'commit -q --amend -m rewritten'); git(origin, 'checkout -q -')
      await ensurePlanet(root, url)
      return { sat, tip, planet: planetPath(root, url) }
    }
    const readable = (sat: string, tip: string) => { try { return out(sat, `cat-file -t ${tip}`) === 'commit' && out(sat, 'log --oneline -1 mine').length > 0 } catch { return false } }

    it.each([
      ['git gc', 'gc -q'],
      ['git gc --prune=now', 'gc -q --prune=now'],
      ['git prune (unconditional)', 'prune'],
    ])('the task keeps working after %s is run on the planet', async (_label, cmd) => {
      const { sat, tip, planet } = await scenario()
      git(planet, cmd)
      expect(readable(sat, tip)).toBe(true)
    })

    it('shows what the safeguards protect against: without them the same history is lost', async () => {
      const { sat, tip, planet } = await scenario()
      git(planet, 'config gc.pruneExpire now'); git(planet, 'config core.logAllRefUpdates false')
      git(planet, 'reflog expire --expire=now --all'); git(planet, 'gc -q --prune=now')
      expect(readable(sat, tip)).toBe(false)
    })

    it('does not delete a planet branch when upstream deletes it (no pruning on refresh)', async () => {
      git(origin, 'branch gone'); await cloneRepo(root, 't1', url)
      git(origin, 'branch -D gone -q'); await ensurePlanet(root, url)
      expect(out(planetPath(root, url), 'branch --list gone')).toContain('gone')
    })

    it('but new checkouts do not show branches that no longer exist upstream', async () => {
      git(origin, 'branch gone'); await cloneRepo(root, 't1', url)
      git(origin, 'branch -D gone -q')
      const sat = await cloneRepo(root, 't2', url)
      expect(out(sat, 'branch -r')).not.toContain('origin/gone')
    })
  })

  it('moves a damaged planet aside, rather than deleting it, and rebuilds it', async () => {
    await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)
    fs.rmSync(path.join(planet, 'HEAD')); fs.rmSync(path.join(planet, 'objects'), { recursive: true })
    expect(await planetHealthy(planet)).toBe(false)
    const sat = await cloneRepo(root, 't2', url)
    expect(fs.existsSync(path.join(sat, 'README.md'))).toBe(true)
    expect(await planetHealthy(planet)).toBe(true)
    expect(planetDirs().some((d) => d.includes('.corrupt-'))).toBe(true)
  })

  it('follows the remote when its default branch changes, so new tasks start on the new default', async () => {
    git(origin, 'branch develop'); await cloneRepo(root, 't1', url)
    const old = branch(origin)
    git(origin, 'checkout -q develop'); git(origin, `branch -D ${old} -q`)
    const sat = await cloneRepo(root, 't2', url)
    expect(branch(sat)).toBe('develop')
  })

  describe('if the planet is deleted by hand', () => {
    it('rebuilds it before the next prompt, which heals every task that used it', async () => {
      const a = await cloneRepo(root, 'ta', url), b = await cloneRepo(root, 'tb', url)
      fs.rmSync(planetPath(root, url), { recursive: true })
      expect(() => out(a, 'log --oneline -1')).toThrow() // the borrowed history is gone

      expect(await repairSatellite(root, a)).toBe(true)
      expect(out(a, 'log --oneline -1')).toBeTruthy()
      expect(out(b, 'log --oneline -1')).toBeTruthy() // healed too: same path, same content
      expect(await repairSatellite(root, a)).toBe(false) // healthy now: nothing to do
    })

    it('does nothing for checkouts that do not borrow anything (older full clones)', async () => {
      const full = path.join(tmpDir('tuska-full-'), 'clone'); made.push(path.dirname(full))
      git(origin, `clone -q ${origin} ${full}`)
      expect(await repairSatellite(root, full)).toBe(false)
    })

    it('refuses to guess when the planet cannot be matched to the checkout’s remote', async () => {
      const sat = await cloneRepo(root, 't1', url)
      fs.rmSync(planetPath(root, url), { recursive: true })
      git(sat, 'remote set-url origin https://example.com/someone/else.git')
      await expect(repairSatellite(root, sat)).rejects.toThrow(/cannot be restored automatically/)
    })
  })

  describe('making a checkout independent (before deleting a planet)', () => {
    it('copies the borrowed history in, so the planet can then be deleted safely', async () => {
      const sat = await cloneRepo(root, 't1', url)
      fs.writeFileSync(path.join(sat, 'mine.txt'), 'mine'); git(sat, 'add -A'); git(sat, 'commit -qm mine')
      expect(await detachFromPlanet(sat)).toBe(true)
      expect(fs.existsSync(path.join(sat, '.git/objects/info/alternates'))).toBe(false)

      fs.rmSync(path.join(root, PLANETS_DIR), { recursive: true })
      expect(out(sat, 'rev-list --count HEAD')).toBe(String(Number(out(origin, 'rev-list --count HEAD')) + 1))
      expect(() => git(sat, 'fsck --connectivity-only')).not.toThrow()
      expect(fs.readFileSync(path.join(sat, 'README.md'), 'utf8')).toBe('hello\n')
    })
    it('says so when a checkout was already independent', async () => {
      const sat = await cloneRepo(root, 't1', url)
      await detachFromPlanet(sat)
      expect(await detachFromPlanet(sat)).toBe(false)
    })
  })

  it('keeps the planet out of reach: it is never a valid place to run an agent or inspect', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const planet = planetPath(root, url)
    expect(isInsidePlanets(root, planet)).toBe(true)
    expect(isInsidePlanets(root, sat)).toBe(false)
    expect(() => validateCheckout(root, planet)).toThrow('Checkout not found')
    expect(() => validateCheckout(root, path.join(planet, 'objects'))).toThrow('Checkout not found')
    expect(() => validateCheckout(root, path.join(root, PLANETS_DIR))).toThrow('Checkout not found')
    expect(validateCheckout(root, sat)).toContain('t1')
  })
})

describe('the new-project wizard probe', () => {
  it('makes the planet and leaves no checkout; discarding then removes the planet', async () => {
    const r = await probeRepo(root, url)
    expect(r.planetCreated).toBe(true)
    expect(await planetHealthy(planetPath(root, url))).toBe(true)
    expect(fs.existsSync(path.join(root, path.basename(origin)))).toBe(false) // the throwaway satellite is gone

    expect(discardPlanet(root, url)).toBe(true)
    expect(fs.existsSync(planetPath(root, url))).toBe(false)
  })

  it('detects a web project straight from the planet (which has no working files), and the package manager from its lockfile', async () => {
    fs.writeFileSync(path.join(origin, 'package.json'), JSON.stringify({ devDependencies: { vite: '^5' }, scripts: { dev: 'vite', build: 'vite build' } }))
    fs.writeFileSync(path.join(origin, 'pnpm-lock.yaml'), '')
    git(origin, 'add -A'); git(origin, 'commit -qm web')
    const r = await probeRepo(root, url)
    expect(fs.existsSync(path.join(planetPath(root, url), 'package.json'))).toBe(false) // bare: nothing to read from disk
    expect(r.webApp).toEqual({ framework: 'Vite', scripts: ['dev'] })
    expect(r.devCommands).toEqual(['pnpm run dev'])
  })

  it('reports no web project for a repository without a package.json', async () => {
    const r = await probeRepo(root, url)
    expect(r.webApp).toBeUndefined()
    expect(r.devCommands).toEqual([])
  })

  it('reports an existing planet as not created, and refuses to discard one that checkouts depend on', async () => {
    await cloneRepo(root, 't1', url)
    expect((await probeRepo(root, url)).planetCreated).toBe(false)
    expect(discardPlanet(root, url)).toBe(false)
    expect(await planetHealthy(planetPath(root, url))).toBe(true)
  })
})

describe('searching file contents in the planet', () => {
  const write = (name: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(origin, name)), { recursive: true })
    fs.writeFileSync(path.join(origin, name), text)
  }
  const commitAll = () => { git(origin, 'add -A'); git(origin, 'commit -qm more') }

  it('finds literal text with its file and line, skipping binary files', async () => {
    write('src/a.txt', 'first\nneedle (a.b)*\nlast\n'); write('bin.dat', Buffer.from('\0needle (a.b)*')); commitAll()
    await ensurePlanet(root, url)
    const r = await searchPlanetContent(root, url, '(a.b)*', true)
    expect(r).toEqual({ matches: [{ path: 'src/a.txt', line: 2, text: 'needle (a.b)*' }], truncated: false })
  })

  it('ignores case unless asked to match it, and reports no matches as an empty result', async () => {
    write('c.txt', 'Hello\n'); commitAll()
    await ensurePlanet(root, url)
    expect((await searchPlanetContent(root, url, 'hello', false)).matches.map((m) => m.path)).toContain('c.txt')
    expect((await searchPlanetContent(root, url, 'hello', true)).matches.map((m) => m.path)).not.toContain('c.txt')
    expect(await searchPlanetContent(root, url, 'zzz-not-there', false)).toEqual({ matches: [], truncated: false })
  })

  it('caps the number of matches, and refuses an unusable query or an unfetched project', async () => {
    write('many.txt', 'x\n'.repeat(MAX_CONTENT_MATCHES + 50)); commitAll()
    await ensurePlanet(root, url)
    const r = await searchPlanetContent(root, url, 'x', true)
    expect(r.matches).toHaveLength(MAX_CONTENT_MATCHES)
    expect(r.truncated).toBe(true)
    await expect(searchPlanetContent(root, url, '', true)).rejects.toThrow('Invalid search text')
    await expect(searchPlanetContent(root, 'file:///nowhere/else', 'x', true)).rejects.toThrow('not been fetched')
  })

  it('treats a query starting with a dash as text, not as an option', async () => {
    write('d.txt', '--version\n'); commitAll()
    await ensurePlanet(root, url)
    expect((await searchPlanetContent(root, url, '--version', true)).matches).toHaveLength(1)
  })
})

describe('+/- counts against the planet', () => {
  const work = (sat: string) => { fs.writeFileSync(path.join(sat, 'work.txt'), '1\n2\n3\n'); git(sat, 'add -A'); git(sat, 'commit -qm work') }

  it('refreshes a planet only when it is older than the allowed age, and never creates one', async () => {
    expect(await refreshPlanetIfStale(root, url, 600_000)).toBe(false) // no planet yet
    expect(fs.existsSync(path.join(root, PLANETS_DIR))).toBe(false)
    const sat = await cloneRepo(root, 't1', url)
    commitUpstream('news.txt')
    expect(await refreshPlanetIfStale(root, url, 600_000)).toBe(false) // the clone just updated it
    expect(out(planetPath(root, url), `rev-parse ${branch(origin)}`)).not.toBe(out(origin, 'rev-parse HEAD'))
    expect(await refreshPlanetIfStale(root, url, 0)).toBe(true)
    expect(out(planetPath(root, url), `rev-parse ${branch(origin)}`)).toBe(out(origin, 'rev-parse HEAD'))
    expect(out(sat, `rev-parse origin/${branch(origin)}`)).not.toBe(out(origin, 'rev-parse HEAD')) // the satellite's own refs are left alone
  })

  it('drops to zero once the work is merged upstream (even squashed), after the planet is refreshed', async () => {
    const sat = await cloneRepo(root, 't1', url)
    work(sat)
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 3, removed: 0 })

    // Squash-merge: the same change lands upstream under a different commit.
    fs.writeFileSync(path.join(origin, 'work.txt'), '1\n2\n3\n'); git(origin, 'add -A'); git(origin, 'commit -qm squashed')
    commitUpstream('other.txt')
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 3 }) // nothing has refreshed the planet yet
    await refreshPlanetIfStale(root, url, 0)
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 0, removed: 0, unpushed: 1 })
    expect(await getRepoState(sat)).toMatchObject({ added: 3 }) // without the checkouts root the planet is not consulted

    fs.appendFileSync(path.join(sat, 'work.txt'), '4\n') // later edits still count
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 1, removed: 0 })
  })

  it('reports merged once the committed work is in the target branch (even squashed), and not before', async () => {
    const sat = await cloneRepo(root, 't1', url)
    expect((await getRepoState(sat, undefined, root)).merged).toBe(true) // nothing beyond the target yet
    work(sat)
    expect((await getRepoState(sat, undefined, root)).merged).toBe(false)
    fs.writeFileSync(path.join(origin, 'work.txt'), '1\n2\n3\n'); git(origin, 'add -A'); git(origin, 'commit -qm squashed')
    expect((await getRepoState(sat, undefined, root)).merged).toBe(false) // the planet has not been refreshed
    await refreshPlanetIfStale(root, url, 0)
    expect((await getRepoState(sat, undefined, root)).merged).toBe(true)
  })

  it('still counts work that upstream does not have, and ignores upstream commits the task never saw', async () => {
    const sat = await cloneRepo(root, 't1', url)
    work(sat)
    commitUpstream('unrelated.txt')
    await refreshPlanetIfStale(root, url, 0)
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 3, removed: 0 })
  })

  it('uses the checkout’s own origin when that is newer than the planet', async () => {
    const sat = await cloneRepo(root, 't1', url)
    work(sat)
    fs.writeFileSync(path.join(origin, 'work.txt'), '1\n2\n3\n'); git(origin, 'add -A'); git(origin, 'commit -qm squashed')
    git(sat, 'fetch -q origin') // the planet has not been refreshed
    expect(await getRepoState(sat, undefined, root)).toMatchObject({ added: 0, removed: 0 })
  })
})

describe('removing a checkout safely', () => {
  it('deletes a clean checkout without force', async () => {
    const sat = await cloneRepo(root, 't1', url)
    await removeCheckout(root, sat)
    expect(fs.existsSync(sat)).toBe(false)
  })

  it('refuses uncommitted work, unpushed commits and stashes, but obeys force', async () => {
    const sat = await cloneRepo(root, 't1', url)
    fs.writeFileSync(path.join(sat, 'new.txt'), 'x')
    await expect(removeCheckout(root, sat)).rejects.toThrow(/exists nowhere else/)
    git(sat, 'add -A'); git(sat, '-c user.name=t -c user.email=t@t commit -qm work')
    await expect(removeCheckout(root, sat)).rejects.toThrow(/1 unpushed/)
    expect(fs.existsSync(sat)).toBe(true)
    await removeCheckout(root, sat, true)
    expect(fs.existsSync(sat)).toBe(false)
  })

  it('refuses a checkout with a stash, and one whose state cannot be read', async () => {
    const sat = await cloneRepo(root, 't1', url)
    fs.writeFileSync(path.join(sat, 'README.md'), 'changed')
    git(sat, '-c user.name=t -c user.email=t@t stash')
    await expect(removeCheckout(root, sat)).rejects.toThrow(/1 stashed/)
    await removeCheckout(root, sat, true)

    const broken = await cloneRepo(root, 't2', url)
    fs.rmSync(path.join(broken, '.git', 'HEAD')) // git can no longer read it, so we cannot know it is safe
    await expect(removeCheckout(root, broken)).rejects.toThrow(/could not check|exists nowhere else/)
    expect(fs.existsSync(broken)).toBe(true)
  })

  it('refuses to discard a planet that a checkout still borrows from, even one made under another repo name', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const renamed = path.join(root, 'other-name', 't1')
    fs.mkdirSync(path.dirname(renamed), { recursive: true })
    fs.renameSync(sat, renamed)
    expect(discardPlanet(root, url)).toBe(false)
    expect(fs.existsSync(planetPath(root, url))).toBe(true)
  })
})

describe('changing a project\'s origin', () => {
  /** A second repository that is a copy of the first (a fork or a move), and one with an unrelated history. */
  const mirror = () => { const parent = tmpDir('tuska-repo-'); made.push(parent); const d = path.join(parent, 'clone'); git(parent, `clone -q ${origin} ${d}`); return d }
  // (Identical content and timestamps would give the very same root commit, so reword it.)
  const unrelated = () => { const d = makeRepo(); made.push(d); git(d, '-c user.name=t -c user.email=t@t commit -q --amend -m unrelated-root'); return d }
  const alternates = (sat: string) => fs.readFileSync(path.join(sat, '.git/objects/info/alternates'), 'utf8').split('\n').filter(Boolean).map((p) => path.normalize(p))

  it('accepts the same history under another URL, re-points existing checkouts, and keeps their old planet as a second source', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const copy = mirror(), newUrl = `file://${copy}`
    const r = await changeOrigin(root, url, newUrl)
    expect(r).toEqual({ ok: true, updated: 1 })
    expect(out(sat, 'remote get-url origin')).toBe(newUrl)
    expect(alternates(sat)).toEqual([path.join(planetPath(root, newUrl), 'objects'), path.join(planetPath(root, url), 'objects')])
    expect(await planetHealthy(planetPath(root, url))).toBe(true) // never deleted: the checkout may still need it
    // The checkout still works, and a lost new planet is rebuilt for it (its first alternate matches its new origin).
    expect(out(sat, 'rev-list --count HEAD')).toBe(out(origin, 'rev-list --count HEAD'))
    fs.rmSync(planetPath(root, newUrl), { recursive: true, force: true })
    expect(await repairSatellite(root, sat)).toBe(true)
    expect(await planetHealthy(planetPath(root, newUrl))).toBe(true)
  })

  it('leaves a checkout alone whose origin is not the old URL', async () => {
    const sat = await cloneRepo(root, 't1', url)
    git(sat, 'remote set-url origin file:///somewhere/else')
    const r = await changeOrigin(root, url, `file://${mirror()}`)
    expect(r).toEqual({ ok: true, updated: 0 })
    expect(out(sat, 'remote get-url origin')).toBe('file:///somewhere/else')
  })

  it('refuses an unrelated repository, changes nothing, and removes the planet it made for it', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const other = `file://${unrelated()}`
    expect(await changeOrigin(root, url, other)).toEqual({ ok: false, reason: 'unrelated' })
    expect(out(sat, 'remote get-url origin')).toBe(url)
    expect(alternates(sat)).toEqual([path.join(planetPath(root, url), 'objects')])
    expect(fs.existsSync(planetPath(root, other))).toBe(false)
  })

  it('rejects, changing nothing, when the new URL cannot be fetched', async () => {
    const sat = await cloneRepo(root, 't1', url)
    await expect(changeOrigin(root, url, 'file:///nonexistent/repo')).rejects.toThrow()
    expect(out(sat, 'remote get-url origin')).toBe(url)
  })

  it('treats a spelling of the same URL (trailing slash or .git) as the same planet and just re-points checkouts', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const spelled = `${url}/`
    expect(planetPath(root, spelled)).toBe(planetPath(root, url))
    expect(await changeOrigin(root, url, spelled)).toEqual({ ok: true, updated: 1 })
    expect(out(sat, 'remote get-url origin')).toBe(spelled)
    expect(planetDirs()).toHaveLength(1)
  })

  it('refuses when the old repository cannot be read to compare, rather than guessing', async () => {
    await cloneRepo(root, 't1', url)
    const copy = mirror()
    fs.rmSync(planetPath(root, url), { recursive: true, force: true })
    fs.rmSync(origin, { recursive: true, force: true }) // the old remote is gone too, so the planet cannot be rebuilt
    expect(await changeOrigin(root, url, `file://${copy}`)).toEqual({ ok: false, reason: 'unverifiable' })
  })

  it('refuses an invalid URL', async () => {
    await expect(changeOrigin(root, url, 'not a url')).rejects.toThrow(/Invalid Git URL/)
  })
})

describe('origin, upstream and planet remotes', () => {
  /** A repository sharing origin's history, standing in for the project's upstream (origin being a fork of it). */
  let up: string, upUrl: string
  beforeEach(() => {
    const parent = tmpDir('tuska-up-'); made.push(parent); up = path.join(parent, 'clone')
    git(root, `clone -q ${origin} ${up}`)
    git(up, 'config user.email t@example.com'); git(up, 'config user.name T')
    upUrl = `file://${up}`
  })
  const commitIn = (dir: string, name: string, body = name) => { fs.writeFileSync(path.join(dir, name), body); git(dir, 'add -A'); git(dir, `commit -qm ${name}`) }
  const remotes = (dir: string) => out(dir, 'remote').split('\n').filter(Boolean).sort()
  const rev = (dir: string, ref: string) => out(dir, `rev-parse ${ref}`)
  const work = (sat: string) => { fs.writeFileSync(path.join(sat, 'work.txt'), '1\n2\n3\n'); git(sat, 'add -A'); git(sat, 'commit -qm work') }

  it('gives the planet an upstream remote, kept apart from its own branches', async () => {
    const planet = await ensurePlanet(root, url, () => {}, undefined, upUrl)
    expect(remotes(planet)).toEqual(['origin', 'upstream'])
    expect(out(planet, 'config remote.upstream.url')).toBe(upUrl)
    expect(rev(planet, `refs/remotes/upstream/${branch(up)}`)).toBe(rev(up, 'HEAD'))

    commitIn(up, 'news.txt')
    await ensurePlanet(root, url, () => {}, undefined, upUrl) // later refreshes fetch it too
    expect(rev(planet, `refs/remotes/upstream/${branch(up)}`)).toBe(rev(up, 'HEAD'))
    expect(rev(planet, `refs/heads/${branch(origin)}`)).toBe(rev(origin, 'HEAD')) // origin's branches are untouched by upstream's
    expect(out(planet, 'for-each-ref refs/heads').includes('upstream')).toBe(false)
  })

  it('leaves the planet alone when the upstream is unknown, and removes it when cleared or the same as origin', async () => {
    const planet = await ensurePlanet(root, url, () => {}, undefined, upUrl)
    await ensurePlanet(root, url) // a caller that does not know the upstream (the file browser, say)
    expect(remotes(planet)).toEqual(['origin', 'upstream'])
    await ensurePlanet(root, url, () => {}, undefined, '')
    expect(remotes(planet)).toEqual(['origin'])
    await ensurePlanet(root, url, () => {}, undefined, upUrl)
    await ensurePlanet(root, url, () => {}, undefined, `${url}/`) // origin again, by another spelling
    expect(remotes(planet)).toEqual(['origin'])
  })

  it('carries on when the upstream cannot be reached', async () => {
    const lines: string[] = []
    const planet = await ensurePlanet(root, url, (l) => lines.push(l), undefined, `file://${path.join(root, 'nowhere')}`)
    expect(planetHealthyDir(planet)).toBe(true)
    expect(lines.some((l) => l.startsWith('Could not update upstream'))).toBe(true)
    expect((await cloneRepo(root, 't1', url, () => {}, `file://${path.join(root, 'nowhere')}`)).length).toBeGreaterThan(0)
  })
  const planetHealthyDir = (d: string) => out(d, 'rev-parse --is-bare-repository') === 'true'

  it('gives a satellite origin (the real remote), upstream and a read-only planet remote', async () => {
    const sat = await cloneRepo(root, 't1', url, () => {}, upUrl)
    const planet = planetPath(root, url)
    expect(remotes(sat)).toEqual(['origin', 'planet', 'upstream'])
    expect(out(sat, 'config remote.origin.url')).toBe(url)
    expect(out(sat, 'config remote.upstream.url')).toBe(upUrl)
    expect(path.resolve(out(sat, 'config remote.planet.url'))).toBe(path.resolve(planet))
    // What the planet knows about upstream, as seen from the satellite, without the satellite having talked to it.
    expect(rev(sat, `planet/upstream/${branch(up)}`)).toBe(rev(up, 'HEAD'))
    expect(() => git(sat, `push planet HEAD:refs/heads/nope`)).toThrow() // nothing can be pushed to the planet
    expect(out(planet, 'for-each-ref refs/heads/nope')).toBe('')
  })

  it('makes no upstream remote for a project without one, or whose upstream is its origin', async () => {
    const a = await cloneRepo(root, 't1', url)
    expect(remotes(a)).toEqual(['origin', 'planet'])
    const b = await cloneRepo(root, 't2', url, () => {}, url)
    expect(remotes(b)).toEqual(['origin', 'planet'])
  })

  it('refreshing the project brings checkouts made earlier up to date with the new remotes and upstream commits', async () => {
    const sat = await cloneRepo(root, 't1', url) // made before the project had an upstream
    expect(remotes(sat)).toEqual(['origin', 'planet'])
    commitIn(up, 'news.txt')
    expect(await refreshProjectPlanet(root, url, 600, upUrl)).toBe(true) // young, but its upstream has changed
    expect(remotes(sat)).toEqual(['origin', 'planet', 'upstream'])
    expect(out(sat, 'config remote.upstream.url')).toBe(upUrl)
    expect(rev(sat, `planet/upstream/${branch(up)}`)).toBe(rev(up, 'HEAD'))
    expect(await refreshProjectPlanet(root, url, 600, upUrl)).toBe(false) // nothing changed, and it is young
  })

  it('a checkout that never saw upstream still judges merged against it, once the planet has fetched it', async () => {
    const sat = await cloneRepo(root, 't1', url) // no upstream remote of its own
    await refreshProjectPlanet(root, url, 600, upUrl)
    const target = `upstream/${branch(up)}`
    work(sat)
    expect((await getRepoState(sat, target, root)).merged).toBe(false)

    // The work lands in upstream (squashed: a different commit), not in origin. Only the planet fetches.
    commitIn(up, 'work.txt', '1\n2\n3\n')
    expect((await getRepoState(sat, target, root, true)).merged).toBe(false) // the planet has not been refreshed yet
    await refreshPlanetIfStale(root, url, 0, upUrl)
    expect((await getRepoState(sat, target, root)).merged).toBe(true) // read straight from the planet
    expect((await getRepoState(sat, target, root, true)).merged).toBe(true) // and after fetching from it
    expect(rev(sat, `planet/upstream/${branch(up)}`)).toBe(rev(up, 'HEAD'))
  })

  it('is not fooled by a fork whose own main has not caught up with upstream', async () => {
    const sat = await cloneRepo(root, 't1', url, () => {}, upUrl)
    work(sat)
    commitIn(up, 'work.txt', '1\n2\n3\n') // merged upstream, but origin (the fork) is unchanged
    await refreshPlanetIfStale(root, url, 0, upUrl)
    expect((await getRepoState(sat, `upstream/${branch(up)}`, root)).merged).toBe(true)
    expect((await getRepoState(sat, `origin/${branch(origin)}`, root)).merged).toBe(false)
  })

  it('falls back to origin when the target names an upstream the project does not have', async () => {
    const sat = await cloneRepo(root, 't1', url)
    work(sat)
    expect(await getRepoState(sat, `upstream/${branch(up)}`, root, true)).toMatchObject({ merged: false, added: 3 })
  })

  it('fetching from the planet is skipped, quietly, for a checkout without a planet remote', async () => {
    const sat = await cloneRepo(root, 't1', url)
    git(sat, 'remote remove planet')
    expect(await fetchFromPlanet(sat)).toBe(false)
    expect((await getRepoState(sat, undefined, root, true)).head).toBeTruthy()
  })

  it('configuring a checkout is repeatable, and replaces a stale upstream URL', async () => {
    const sat = await cloneRepo(root, 't1', url, () => {}, upUrl)
    const planet = planetPath(root, url)
    git(sat, 'remote set-url upstream file:///somewhere/else')
    await configureSatelliteRemotes(sat, planet, url, upUrl)
    await configureSatelliteRemotes(sat, planet, url, upUrl)
    expect(out(sat, 'config remote.upstream.url')).toBe(upUrl)
    expect(out(sat, 'config --get-all remote.planet.fetch').split('\n')).toHaveLength(1)
    await configureSatelliteRemotes(sat, planet, url) // an unknown upstream leaves it as it is
    expect(out(sat, 'config remote.upstream.url')).toBe(upUrl)
  })

  it('changing the origin re-points the checkouts’ planet remote at the new planet', async () => {
    const sat = await cloneRepo(root, 't1', url)
    const moved = makeRepo(); made.push(moved)
    fs.rmSync(moved, { recursive: true }); git(root, `clone -q ${origin} ${moved}`)
    const newUrl = `file://${moved}`
    expect(await changeOrigin(root, url, newUrl)).toMatchObject({ ok: true, updated: 1 })
    expect(out(sat, 'config remote.origin.url')).toBe(newUrl)
    expect(path.resolve(out(sat, 'config remote.planet.url'))).toBe(path.resolve(planetPath(root, newUrl)))
  })

  it('rejects an upstream address that is not allowed', async () => {
    await expect(cloneRepo(root, 't1', url, () => {}, 'ext::sh -c evil')).rejects.toThrow(/upstream/i)
    await expect(refreshProjectPlanet(root, url, 5, 'ext::sh -c evil')).rejects.toThrow(/upstream/i)
  })
})
