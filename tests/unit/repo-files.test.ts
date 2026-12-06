import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planInstall, repoFilesFromGit, detectWebApp } from '../../electron/setup'
import { git, tmpDir } from './helpers'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

/** A bare clone of a repository holding `files`, which is what the planet is. */
function bareWith(files: Record<string, string>): string {
  const work = tmpDir('tuska-rf-work-')
  const bare = tmpDir('tuska-rf-bare-')
  dirs.push(work, bare)
  git(work, 'init -q')
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true })
    fs.writeFileSync(path.join(work, name), text)
  }
  if (Object.keys(files).length) { git(work, 'add -A'); git(work, 'commit -qm init') }
  else git(work, 'commit -q --allow-empty -m init')
  git(bare, `clone -q --bare "${work}" .`)
  return bare
}

describe('repoFilesFromGit', () => {
  it('lists top-level files and parses package.json from HEAD without a working copy', async () => {
    const bare = bareWith({ 'package.json': JSON.stringify({ scripts: { dev: 'vite' } }), 'package-lock.json': '{}', 'src/index.ts': '' })
    const files = await repoFilesFromGit(bare)
    expect(files.has('package.json')).toBe(true)
    expect(files.has('package-lock.json')).toBe(true)
    expect(files.has('yarn.lock')).toBe(false)
    expect(files.has('src/index.ts')).toBe(false) // only the top level is listed
    expect(files.packageJson()).toEqual({ scripts: { dev: 'vite' } })
  })

  it('has no package.json when there is none, or when it is not valid JSON', async () => {
    expect((await repoFilesFromGit(bareWith({ 'README.md': 'x' }))).packageJson()).toBeUndefined()
    const broken = await repoFilesFromGit(bareWith({ 'package.json': '{ not json' }))
    expect(broken.has('package.json')).toBe(true)
    expect(broken.packageJson()).toBeUndefined()
  })

  it('copes with a repository whose HEAD has no files, and with one that is not a repository at all', async () => {
    const empty = await repoFilesFromGit(bareWith({}))
    expect(empty.has('package.json')).toBe(false)
    expect(empty.packageJson()).toBeUndefined()
    const nowhere = tmpDir('tuska-rf-none-')
    dirs.push(nowhere)
    expect((await repoFilesFromGit(nowhere)).has('anything')).toBe(false)
  })

  it('feeds the planners the same way a folder would', async () => {
    const files = await repoFilesFromGit(bareWith({ 'package.json': JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^5' } }), 'pnpm-lock.yaml': '' }))
    expect(planInstall(files)).toMatchObject({ manager: 'pnpm', frozen: true })
    expect(detectWebApp(files)).toBeDefined()
  })
})
