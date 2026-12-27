import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cloneRepo } from '../../electron/agent'
import { releasePort, PORT_RANGE } from '../../electron/ports'
import { seedBlocker } from '../../electron/seedInstall'
import { killSetups, detectWebApp, devServerEnv, devServerNote, planInstall, rankDevScripts, setupCheckout, suggestDevCommands } from '../../electron/setup'
import { git, tmpDir } from './helpers'

const made: string[] = []
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

type Files = Record<string, string>
/** Writes a small Node project (with a local file: dependency, so installs work offline) and commits it. */
function nodeRepo(files: Files, { lock = true, gitignore = false }: { lock?: boolean; gitignore?: boolean } = {}): string {
  const dir = tmpDir('tuska-setup-repo-'); made.push(dir)
  const all: Files = {
    'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' } }),
    'local-dep/package.json': JSON.stringify({ name: 'local-dep', version: '1.0.0' }),
    'local-dep/index.js': 'module.exports = 42\n',
    'README.md': 'hello\n',
    ...(gitignore ? { '.gitignore': 'node_modules\n' } : {}),
    ...files,
  }
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
  git(dir, 'init -q')
  if (lock) execSync('npm install --package-lock-only --offline --no-audit --no-fund --ignore-scripts', { cwd: dir, stdio: 'ignore' })
  git(dir, 'add -A'); git(dir, 'commit -qm init')
  return dir
}

/** A real satellite checkout of `origin`, as the app makes it. */
async function checkout(origin: string): Promise<string> {
  const root = tmpDir('tuska-setup-co-'); made.push(root)
  return cloneRepo(root, 't1', `file://${origin}`)
}
const out = (cwd: string, cmd: string) => git(cwd, cmd).toString().trim()
/** An environment in which install scripts run, whatever this machine's ~/.npmrc says (this one sets ignore-scripts=true). */
const withScripts: NodeJS.ProcessEnv = { ...process.env, npm_config_ignore_scripts: 'false' }
/** This process's environment with `set` applied. Names match case-insensitively, as on Windows, where CI may already define NPM_CONFIG_USERCONFIG. */
function envWith(set: Record<string, string>, drop: string[] = []): NodeJS.ProcessEnv {
  const gone = new Set([...Object.keys(set), ...drop].map((k) => k.toLowerCase()))
  return { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !gone.has(k.toLowerCase()))), ...set }
}

describe('suggesting dev-server commands', () => {
  it('puts dev, start and serve first, and test/build-ish variants last, otherwise keeping package.json order', () => {
    expect(rankDevScripts(['serve:python:testing', 'serve:microbit', 'start', 'serve:gh-auth', 'dev', 'serve:python:dist:playwright', 'serve:python']))
      .toEqual(['dev', 'start', 'serve:microbit', 'serve:python', 'serve:python:testing', 'serve:gh-auth', 'serve:python:dist:playwright'])
  })
  it('writes them for the project’s package manager', () => {
    expect(suggestDevCommands('npm', ['dev'])).toEqual(['npm run dev'])
    expect(suggestDevCommands('pnpm', ['dev', 'start'])).toEqual(['pnpm run dev', 'pnpm run start'])
  })
})

describe('planInstall: which package manager and command', () => {
  const dir = (files: Files) => { const d = tmpDir('tuska-plan-'); made.push(d); for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(d, f), c); return d }
  const pkg = (extra: object = {}) => JSON.stringify({ name: 'x', ...extra })
  const label = (files: Files, env?: NodeJS.ProcessEnv) => planInstall(dir(files), env)?.label

  it.each([
    ['package-lock.json', 'npm ci'],
    ['npm-shrinkwrap.json', 'npm ci'],
    ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'],
    ['yarn.lock', 'yarn install --frozen-lockfile'],
    ['bun.lockb', 'bun install --frozen-lockfile'],
    ['bun.lock', 'bun install --frozen-lockfile'],
  ])('a %s means: %s', (lockfile, expected) => {
    expect(label({ 'package.json': pkg(), [lockfile]: '' })).toBe(expected)
  })
  it('uses the modern yarn command for yarn 2+ (a .yarnrc.yml, or the packageManager field)', () => {
    expect(label({ 'package.json': pkg(), 'yarn.lock': '', '.yarnrc.yml': '' })).toBe('yarn install --immutable')
    expect(label({ 'package.json': pkg({ packageManager: 'yarn@4.1.0' }), 'yarn.lock': '' })).toBe('yarn install --immutable')
    expect(label({ 'package.json': pkg({ packageManager: 'yarn@1.22.0' }), 'yarn.lock': '' })).toBe('yarn install --frozen-lockfile')
  })
  it('never rewrites or creates a lockfile when there is none to follow', () => {
    expect(label({ 'package.json': pkg() })).toBe('npm install --no-package-lock')
    expect(label({ 'package.json': pkg({ packageManager: 'pnpm@9.0.0' }) })).toBe('pnpm install --lockfile=false')
    expect(label({ 'package.json': pkg({ packageManager: 'yarn@1.22.0' }) })).toBe('yarn install --no-lockfile')
  })
  it('prefers the lockfile over a conflicting packageManager field, since the lockfile is what the project uses', () => {
    expect(label({ 'package.json': pkg({ packageManager: 'pnpm@9' }), 'package-lock.json': '' })).toBe('npm ci')
  })
  it('is undefined for a project that is not Node (no package.json, or an unreadable one)', () => {
    expect(planInstall(dir({ 'README.md': 'x' }))).toBeUndefined()
    expect(planInstall(dir({ 'package.json': '{ not json' }))).toBeUndefined()
  })
  it('can be told to skip install scripts', () => {
    expect(label({ 'package.json': pkg(), 'package-lock.json': '' }, { TUSKA_IGNORE_INSTALL_SCRIPTS: '1' })).toBe('npm ci --ignore-scripts')
    expect(label({ 'package.json': pkg(), 'package-lock.json': '' }, {})).toBe('npm ci')
  })
})

describe('detectWebApp', () => {
  const app = (pkg: object) => { const d = tmpDir('tuska-web-'); made.push(d); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg)); return detectWebApp(d) }
  it.each([
    ['vite', 'Vite'], ['next', 'Next.js'], ['nuxt', 'Nuxt'], ['astro', 'Astro'], ['@angular/cli', 'Angular'], ['@vue/cli-service', 'Vue CLI'], ['react-scripts', 'Create React App'],
  ])('recognises %s as %s', (dep, name) => {
    expect(app({ devDependencies: { [dep]: '1.0.0' }, scripts: { dev: 'x' } })?.framework).toBe(name)
  })
  it('lists the scripts that start a server, including ones like serve:python', () => {
    expect(app({ devDependencies: { vite: '*' }, scripts: { 'serve:python': 'vite --port 8081', build: 'vite build', 'serve:microbit': 'vite', test: 'vitest' } })?.scripts)
      .toEqual(['serve:python', 'serve:microbit'])
  })
  it('does not count a project that only uses a bundler for building and testing (no script starts a server)', () => {
    expect(app({ devDependencies: { vite: '*', vitest: '*' }, scripts: { build: 'vite build', test: 'vitest' } })).toBeUndefined()
  })
  it('does not count a project with a start script but no known dev-server framework', () => {
    expect(app({ dependencies: { express: '*' }, scripts: { start: 'node server.js' } })).toBeUndefined()
  })
  it('prefers the full-stack framework when several are present', () => {
    expect(app({ dependencies: { next: '*' }, devDependencies: { vite: '*' }, scripts: { dev: 'next dev' } })?.framework).toBe('Next.js')
  })
})

describe('setupCheckout (real npm, offline)', () => {
  it('installs with `npm ci`, leaving git completely clean even when node_modules is not ignored', async () => {
    const co = await checkout(nodeRepo({}))
    const lines: string[] = []
    const r = await setupCheckout(co, { onProgress: (l) => lines.push(l) })

    expect(r.install).toMatchObject({ command: 'npm ci', ok: true })
    expect(fs.existsSync(path.join(co, 'node_modules', 'local-dep'))).toBe(true)
    expect(lines[0]).toBe('Installing dependencies: npm ci')
    expect(out(co, 'status --porcelain')).toBe('')                       // nothing to commit, nothing untracked
    expect(r.hidden).toContain('node_modules')                           // it was hidden, not ignored by the project
    expect(fs.readFileSync(path.join(co, '.git/info/exclude'), 'utf8')).toContain('/node_modules')
    expect(out(co, 'diff --stat')).toBe('')                              // the lockfile was not rewritten
  })

  it('does not hide what the project already ignores', async () => {
    const co = await checkout(nodeRepo({}, { gitignore: true }))
    const r = await setupCheckout(co)
    expect(r.install?.ok).toBe(true)
    expect(r.hidden).toEqual([])
    expect(fs.readFileSync(path.join(co, '.git/info/exclude'), 'utf8')).not.toContain('node_modules')
  })

  it('creates no lockfile for a project without one', async () => {
    const co = await checkout(nodeRepo({}, { lock: false }))
    const r = await setupCheckout(co)
    expect(r.install).toMatchObject({ command: 'npm install --no-package-lock', ok: true })
    expect(fs.existsSync(path.join(co, 'package-lock.json'))).toBe(false)
    expect(out(co, 'status --porcelain')).toBe('')
  })

  it('puts back a tracked file that an install script modified, and says so', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').appendFileSync('README.md','tampered\\\\n')"` } })
    const co = await checkout(nodeRepo({ 'package.json': pkg }))
    const lines: string[] = []
    const r = await setupCheckout(co, { onProgress: (l) => lines.push(l), env: withScripts })
    expect(r.install?.ok).toBe(true)
    expect(r.restored).toEqual(['README.md'])
    expect(fs.readFileSync(path.join(co, 'README.md'), 'utf8')).toBe('hello\n')
    expect(out(co, 'status --porcelain')).toBe('')
    expect(lines.some((l) => l.startsWith('Put back 1 file the install had modified: README.md'))).toBe(true)
  })

  it('hides new files an install script created', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('generated.txt','x')"` } })
    const co = await checkout(nodeRepo({ 'package.json': pkg }))
    const r = await setupCheckout(co, { env: withScripts })
    expect(r.hidden).toContain('generated.txt')
    expect(fs.existsSync(path.join(co, 'generated.txt'))).toBe(true)
    expect(out(co, 'status --porcelain')).toBe('')
  })

  it('reports a failed install without throwing, with the output to diagnose it', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' }, scripts: { postinstall: 'node -e "console.log(\'about to fail\'); process.exit(3)"' } })
    const co = await checkout(nodeRepo({ 'package.json': pkg }))
    const r = await setupCheckout(co, { env: withScripts })
    expect(r.install?.ok).toBe(false)
    expect(r.install?.error).toMatch(/npm ci failed \(exit code \d+\)/)
    expect(r.log.join('\n')).toContain('about to fail')
    expect(out(co, 'status --porcelain')).toBe('') // even a failed install leaves git clean
  })

  it('gives up on an install that takes too long', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' }, scripts: { postinstall: 'node -e "setTimeout(()=>{},30000)"' } })
    const co = await checkout(nodeRepo({ 'package.json': pkg }))
    const r = await setupCheckout(co, { timeoutMs: 1500, env: withScripts })
    expect(r.install?.ok).toBe(false)
    expect(r.install?.error).toMatch(/did not finish within/)
  }, 30000)

  describe('a long-running install', () => {
    const slowPkg = (seconds = 60) => JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('install-pid.txt', String(process.pid)); console.log('still working'); setTimeout(()=>{}, ${seconds * 1000})"` } })
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    const until = async (cond: () => boolean, ms = 20_000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return cond() }

    it('shows its output while it is still running, not only when it ends', async () => {
      const co = await checkout(nodeRepo({ 'package.json': slowPkg() }))
      const lines: string[] = []
      const done = setupCheckout(co, { env: withScripts, onProgress: (l) => lines.push(l) })
      let finished = false
      void done.then(() => { finished = true })
      expect(await until(() => lines.some((l) => l.includes('still working')))).toBe(true)
      expect(finished).toBe(false) // the line arrived while the install was still going
      killSetups(); await done
    }, 60_000)

    it('is stopped, with everything it started, when the app quits', async () => {
      const co = await checkout(nodeRepo({ 'package.json': slowPkg() }))
      const done = setupCheckout(co, { env: withScripts })
      const pidFile = path.join(co, 'install-pid.txt')
      expect(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '')).toBe(true)
      const pid = Number(fs.readFileSync(pidFile, 'utf8'))
      expect(alive(pid)).toBe(true)
      killSetups()
      const r = await done
      expect(r.install?.ok).toBe(false)
      expect(r.install?.error).toMatch(/was stopped|failed/)
      expect(await until(() => !alive(pid))).toBe(true) // the script npm started is gone too, not left running
    }, 60_000)

    it('has the script it started killed too when it times out', async () => {
      const co = await checkout(nodeRepo({ 'package.json': slowPkg() }))
      const r = await setupCheckout(co, { timeoutMs: 2000, env: withScripts })
      expect(r.install?.error).toMatch(/did not finish within/)
      const pid = Number(fs.readFileSync(path.join(co, 'install-pid.txt'), 'utf8'))
      expect(await until(() => !alive(pid))).toBe(true)
    }, 60_000)

    it('still tidies up after a stopped install, leaving git clean', async () => {
      const co = await checkout(nodeRepo({ 'package.json': slowPkg() }))
      const r = await setupCheckout(co, { timeoutMs: 1500, env: withScripts })
      expect(r.install?.ok).toBe(false)
      expect(r.hidden).toContain('node_modules')
    }, 60_000)
  })

  it('skips install scripts when asked to', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('ran-script.txt','x')"` } })
    const origin = nodeRepo({ 'package.json': pkg })
    const ran = await checkout(origin); await setupCheckout(ran, { env: withScripts })
    expect(fs.existsSync(path.join(ran, 'ran-script.txt'))).toBe(true)

    const without = await checkout(origin)
    const r = await setupCheckout(without, { env: { ...withScripts, TUSKA_IGNORE_INSTALL_SCRIPTS: '1' } })
    expect(r.install).toMatchObject({ command: 'npm ci --ignore-scripts', ok: true, skippedScripts: true })
    expect(fs.existsSync(path.join(without, 'ran-script.txt'))).toBe(false)
  })

  describe("a project's own setup script (.tuska/setup.sh or setup.bat)", () => {
    const win = process.platform === 'win32'
    const name = win ? 'setup.bat' : 'setup.sh'
    /** A script that records what it was told, and fails if asked to (FAIL) so a failure can be tested too. */
    const script = win
      ? ['@echo off', 'echo %TUSKA_PHASE%^|%TUSKA_DONORS%^|%TUSKA_CHECKOUT%> ran.txt', 'exit /b 0', ''].join('\r\n')
      : 'echo "$TUSKA_PHASE|$TUSKA_DONORS|$TUSKA_CHECKOUT" > ran.txt\n'
    const failing = win ? ['@echo off', 'echo no good', 'exit /b 3', ''].join('\r\n') : 'echo no good\nexit 3\n'
    const sibling = (of: string, origin: string, id: string) => cloneRepo(path.dirname(path.dirname(of)), id, `file://${origin}`)

    it('replaces the default install for a trusted project', async () => {
      const co = await checkout(nodeRepo({ [`.tuska/${name}`]: script }))
      const lines: string[] = []
      const r = await setupCheckout(co, { trusted: true, phase: 'install', onProgress: (l) => lines.push(l) })
      expect(r.install).toMatchObject({ command: `.tuska/${name}`, ok: true })
      expect(fs.existsSync(path.join(co, 'node_modules'))).toBe(false) // npm ci did not run
      const [phase, donors] = fs.readFileSync(path.join(co, 'ran.txt'), 'utf8').trim().split('|')
      expect(phase).toBe('pool'); expect(donors).toBe('')
      expect(r.hidden).toContain('ran.txt')
    }, 60_000)

    it('is ignored, with the default install done instead, unless the project is trusted', async () => {
      const co = await checkout(nodeRepo({ [`.tuska/${name}`]: script }))
      const lines: string[] = []
      const r = await setupCheckout(co, { onProgress: (l) => lines.push(l) })
      expect(r.install?.command).toBe('npm ci')
      expect(fs.existsSync(path.join(co, 'ran.txt'))).toBe(false)
      expect(lines.join(' | ')).toContain('not trusted')
    }, 60_000)

    it('reports a failing script, and does not run in the port-only phase', async () => {
      const co = await checkout(nodeRepo({ [`.tuska/${name}`]: failing }))
      const r = await setupCheckout(co, { trusted: true })
      expect(r.install).toMatchObject({ ok: false, error: expect.stringContaining('exit code 3') })
      expect(r.log.join(' | ')).toContain('no good')
      const other = await checkout(nodeRepo({ [`.tuska/${name}`]: script }))
      await setupCheckout(other, { trusted: true, phase: 'port' })
      expect(fs.existsSync(path.join(other, 'ran.txt'))).toBe(false)
    }, 60_000)

    it('offers checkouts that the same script set up successfully as donors, the latest first', async () => {
      const origin = nodeRepo({ [`.tuska/${name}`]: script })
      const first = await checkout(origin)
      await setupCheckout(first, { trusted: true })
      const second = await sibling(first, origin, 't2')
      await setupCheckout(second, { trusted: true })
      expect(fs.readFileSync(path.join(second, 'ran.txt'), 'utf8').split('|')[1]).toBe(first)
      const third = await sibling(first, origin, 't3')
      await setupCheckout(third, { trusted: true, phase: 'all' })
      expect(fs.readFileSync(path.join(third, 'ran.txt'), 'utf8').split('|')[1].split(path.delimiter)).toEqual([second, first])
      expect(fs.readFileSync(path.join(third, 'ran.txt'), 'utf8').split('|')[0]).toBe('task')
    }, 90_000)

    it('does not offer a checkout whose script failed or was a different one', async () => {
      const bad = nodeRepo({ [`.tuska/${name}`]: failing })
      const a = await checkout(bad)
      await setupCheckout(a, { trusted: true })
      const b = await sibling(a, nodeRepo({ [`.tuska/${name}`]: script }), 't2')
      await setupCheckout(b, { trusted: true })
      expect(fs.readFileSync(path.join(b, 'ran.txt'), 'utf8').split('|')[1]).toBe('')
    }, 60_000)
  })

  describe('speeding up installs by copying a matching checkout’s node_modules', () => {
    /** Another checkout of the same project: they share a folder, as tasks do. */
    const sibling = (of: string, origin: string, id: string) => cloneRepo(path.dirname(path.dirname(of)), id, `file://${origin}`)

    it('copies an identical install instead of running npm ci, leaving git as clean as a real install does', async () => {
      const origin = nodeRepo({})
      const first = await checkout(origin)
      expect((await setupCheckout(first, { fastInstall: true })).install?.copiedFrom).toBeUndefined() // nothing to copy from yet
      const second = await sibling(first, origin, 't2')
      const lines: string[] = []
      const r = await setupCheckout(second, { fastInstall: true, onProgress: (l) => lines.push(l) })

      expect(r.install).toMatchObject({ command: 'npm ci', ok: true, copiedFrom: 't1' })
      expect(lines[0]).toContain('Copied the dependencies from a matching checkout (t1)')
      expect(fs.readFileSync(path.join(second, 'node_modules', 'local-dep', 'index.js'), 'utf8').trim()).toBe('module.exports = 42')
      expect(out(second, 'status --porcelain')).toBe('')
      expect(r.hidden).toContain('node_modules')
      // the copy can itself be copied from, and the original is untouched
      const third = await sibling(first, origin, 't3')
      expect((await setupCheckout(third, { fastInstall: true })).install?.copiedFrom).toBeDefined()
      expect(fs.existsSync(path.join(first, 'node_modules', 'local-dep'))).toBe(true)
    })

    it('installs as usual when the option is off', async () => {
      const origin = nodeRepo({})
      const first = await checkout(origin)
      await setupCheckout(first, { fastInstall: true })
      const second = await sibling(first, origin, 't2')
      const lines: string[] = []
      const r = await setupCheckout(second, { fastInstall: false, onProgress: (l) => lines.push(l) })
      expect(r.install).toMatchObject({ ok: true, copiedFrom: undefined })
      expect(lines[0]).toBe('Installing dependencies: npm ci')
    })

    it('does not copy from a checkout whose dependencies have changed since it was installed', async () => {
      const origin = nodeRepo({})
      const first = await checkout(origin)
      await setupCheckout(first, { fastInstall: true })
      // what `npm install something` does: it rewrites the record of what is installed
      fs.appendFileSync(path.join(first, 'node_modules', '.package-lock.json'), ' ')
      const second = await sibling(first, origin, 't2')
      const r = await setupCheckout(second, { fastInstall: true })
      expect(r.install).toMatchObject({ ok: true, copiedFrom: undefined })
      expect(fs.existsSync(path.join(second, 'node_modules', 'local-dep'))).toBe(true)
    })

    it('does not copy when the project has install scripts of its own, which may set up each checkout', async () => {
      const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' }, scripts: { prepare: 'node -e "0"' } })
      const origin = nodeRepo({ 'package.json': pkg })
      const first = await checkout(origin)
      await setupCheckout(first, { fastInstall: true, env: withScripts })
      const second = await sibling(first, origin, 't2')
      expect((await setupCheckout(second, { fastInstall: true, env: withScripts })).install?.copiedFrom).toBeUndefined()
    })

    it('does not copy when the install command differs (for example, install scripts are skipped in one)', async () => {
      const origin = nodeRepo({})
      const first = await checkout(origin)
      await setupCheckout(first, { fastInstall: true, env: withScripts })
      const second = await sibling(first, origin, 't2')
      const r = await setupCheckout(second, { fastInstall: true, env: { ...withScripts, TUSKA_IGNORE_INSTALL_SCRIPTS: '1' } })
      expect(r.install).toMatchObject({ command: 'npm ci --ignore-scripts', ok: true, copiedFrom: undefined })
    })

    it('does not copy anything for a project with no lockfile', async () => {
      const origin = nodeRepo({}, { lock: false })
      const first = await checkout(origin)
      await setupCheckout(first, { fastInstall: true })
      const second = await sibling(first, origin, 't2')
      expect((await setupCheckout(second, { fastInstall: true })).install?.copiedFrom).toBeUndefined()
    })

    it('says which projects can never be copied', () => {
      expect(seedBlocker('npm', true, { name: 'x' })).toBeUndefined()
      expect(seedBlocker('yarn', true, { name: 'x' })).toMatch(/only npm/)
      expect(seedBlocker('npm', false, { name: 'x' })).toMatch(/lockfile/)
      expect(seedBlocker('npm', true, { workspaces: ['packages/*'] })).toMatch(/workspaces/)
      for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) expect(seedBlocker('npm', true, { scripts: { [s]: 'x' } })).toContain(s)
      expect(seedBlocker('npm', true, { scripts: { build: 'x', test: 'y' } })).toBeUndefined()
    })
  })

  it('respects ignore-scripts from the user’s .npmrc: no install scripts run', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('ran-script.txt','x')"` } })
    const co = await checkout(nodeRepo({ 'package.json': pkg }))
    const home = tmpDir('tuska-npmrc-'); made.push(home); fs.writeFileSync(path.join(home, '.npmrc'), 'ignore-scripts=true\n')
    const r = await setupCheckout(co, { env: envWith({ npm_config_userconfig: path.join(home, '.npmrc'), HOME: home, USERPROFILE: home }, ['npm_config_ignore_scripts']) })
    expect(r.install?.ok).toBe(true)
    expect(fs.existsSync(path.join(co, 'ran-script.txt'))).toBe(false)
  })

  it('ignores an inherited npm_config_ignore_scripts env var, so a project .npmrc can enable install scripts', async () => {
    const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, dependencies: { 'local-dep': 'file:./local-dep' },
      scripts: { postinstall: `node -e "require('fs').writeFileSync('ran-script.txt','x')"` } })
    const co = await checkout(nodeRepo({ 'package.json': pkg, '.npmrc': 'ignore-scripts=false\n' }))
    const r = await setupCheckout(co, { env: envWith({ npm_config_ignore_scripts: 'true' }, ['npm_config_userconfig']) })
    expect(r.install?.ok).toBe(true)
    expect(fs.existsSync(path.join(co, 'ran-script.txt'))).toBe(true)
  })

  it('does nothing for a project that is not Node', async () => {
    const dir = tmpDir('tuska-nonode-'); made.push(dir); fs.writeFileSync(path.join(dir, 'README.md'), 'x'); git(dir, 'init -q'); git(dir, 'add -A'); git(dir, 'commit -qm init')
    const r = await setupCheckout(await checkout(dir))
    expect(r.install).toBeUndefined(); expect(r.webApp).toBeUndefined(); expect(r.devPort).toBeUndefined()
    expect(r.restored).toEqual([]); expect(r.hidden).toEqual([])
  })

  describe('web apps and their ports', () => {
    const webPkg = (extra: object = {}) => JSON.stringify({ name: 'web', version: '1.0.0', private: true,
      dependencies: { 'local-dep': 'file:./local-dep' }, devDependencies: { vite: 'file:./fake-vite' }, scripts: { 'serve:app': 'vite --port 8081' }, ...extra })
    const webFiles = { 'package.json': webPkg(), 'fake-vite/package.json': JSON.stringify({ name: 'vite', version: '1.0.0' }) }
    const given: number[] = []
    afterAll(() => given.forEach(releasePort))

    it('recognises a web app and assigns it a port in the task range', async () => {
      const r = await setupCheckout(await checkout(nodeRepo(webFiles)))
      given.push(r.devPort!)
      expect(r.webApp).toEqual({ framework: 'Vite', scripts: ['serve:app'] })
      expect(r.devPort).toBeGreaterThanOrEqual(PORT_RANGE[0]); expect(r.devPort).toBeLessThanOrEqual(PORT_RANGE[1])
    })
    it('gives every web-app task a different port, and skips the ones already taken', async () => {
      const origin = nodeRepo(webFiles)
      const [a, b, c] = await Promise.all([setupCheckout(await checkout(origin)), setupCheckout(await checkout(origin)), setupCheckout(await checkout(origin))])
      given.push(a.devPort!, b.devPort!, c.devPort!)
      expect(new Set([a.devPort, b.devPort, c.devPort]).size).toBe(3)
      const d = await setupCheckout(await checkout(origin), { takenPorts: [a.devPort!, b.devPort!, c.devPort!] })
      given.push(d.devPort!)
      expect([a.devPort, b.devPort, c.devPort]).not.toContain(d.devPort)
    })
    it('still assigns the port when the install fails, so the task can be fixed and used', async () => {
      const bad = nodeRepo({ ...webFiles, 'package.json': webPkg({ scripts: { 'serve:app': 'vite', postinstall: 'node -e "process.exit(1)"' } }) })
      const r = await setupCheckout(await checkout(bad), { env: withScripts })
      given.push(r.devPort!)
      expect(r.install?.ok).toBe(false)
      expect(r.devPort).toBeDefined()
    })
    it('suggests the commands that probably start the dev server', async () => {
      const r = await setupCheckout(await checkout(nodeRepo(webFiles)))
      given.push(r.devPort!)
      expect(r.devCommands).toEqual(['npm run serve:app'])
    })
    describe('in phases, as the new-task pool does them', () => {
      it('the install phase installs and recognises the web app, but chooses no port', async () => {
        const co = await checkout(nodeRepo(webFiles))
        const r = await setupCheckout(co, { phase: 'install', takenPorts: [] })
        expect(r.install).toMatchObject({ command: 'npm ci', ok: true })
        expect(fs.existsSync(path.join(co, 'node_modules'))).toBe(true)
        expect(r.webApp).toEqual({ framework: 'Vite', scripts: ['serve:app'] })
        expect(r.devCommands).toEqual(['npm run serve:app'])
        expect(r.devPort).toBeUndefined()
        expect(r.portError).toBeUndefined()
        expect(r.log.join('\n')).not.toMatch(/Dev server port/)
      })
      it('the port phase chooses a port without installing again', async () => {
        const co = await checkout(nodeRepo(webFiles))
        await setupCheckout(co, { phase: 'install' })
        const marker = path.join(co, 'node_modules', 'marker')
        fs.writeFileSync(marker, 'kept')
        const lines: string[] = []
        const r = await setupCheckout(co, { phase: 'port', onProgress: (l) => lines.push(l) })
        given.push(r.devPort!)
        expect(r.install).toBeUndefined()
        expect(r.devPort).toBeGreaterThanOrEqual(PORT_RANGE[0])
        expect(r.devCommands).toEqual(['npm run serve:app'])
        expect(r.webApp?.framework).toBe('Vite')
        expect(fs.existsSync(marker)).toBe(true) // node_modules was not rebuilt
        expect(lines.some((l) => l.startsWith('Installing'))).toBe(false)
      })
      it('the port phase skips ports already taken', async () => {
        const co = await checkout(nodeRepo(webFiles))
        const a = await setupCheckout(co, { phase: 'port' })
        const b = await setupCheckout(co, { phase: 'port', takenPorts: [a.devPort!] })
        given.push(a.devPort!, b.devPort!)
        expect(b.devPort).not.toBe(a.devPort)
      })
      it('the port phase reports, rather than throws, when no port is left', async () => {
        const r = await setupCheckout(await checkout(nodeRepo(webFiles)), { phase: 'port', takenPorts: Array.from({ length: PORT_RANGE[1] - PORT_RANGE[0] + 1 }, (_, i) => PORT_RANGE[0] + i) })
        expect(r.portError).toMatch(/No free dev-server port left/)
      })
      it('both phases give a non-web project no port', async () => {
        const co = await checkout(nodeRepo({}))
        expect((await setupCheckout(co, { phase: 'install' })).devPort).toBeUndefined()
        expect((await setupCheckout(co, { phase: 'port' })).devPort).toBeUndefined()
      })
      it("'all', and no phase at all, still do both", async () => {
        for (const opts of [{ phase: 'all' as const }, {}]) {
          const r = await setupCheckout(await checkout(nodeRepo(webFiles)), opts)
          given.push(r.devPort!)
          expect(r.install?.ok).toBe(true)
          expect(r.devPort).toBeDefined()
        }
      })
    })
    it('gives a non-web Node project no port', async () => {
      expect((await setupCheckout(await checkout(nodeRepo({})))).devPort).toBeUndefined()
    })
    it('reports, rather than throws, when no port is left', async () => {
      const r = await setupCheckout(await checkout(nodeRepo(webFiles)), { takenPorts: Array.from({ length: PORT_RANGE[1] - PORT_RANGE[0] + 1 }, (_, i) => PORT_RANGE[0] + i) })
      expect(r.devPort).toBeUndefined()
      expect(r.portError).toMatch(/No free dev-server port left/)
    })
  })
})

describe('what the agent is told and given', () => {
  it('sets PORT and TUSKA_PORT, and loads the guard through NODE_OPTIONS', () => {
    const guard = path.resolve('electron/port-guard.cjs')
    const env = devServerEnv(5412, guard, {})
    expect(env).toMatchObject({ PORT: '5412', TUSKA_PORT: '5412' })
    expect(env.NODE_OPTIONS).toBe(`--require "${guard.replace(/\\/g, '\\\\')}"`) // backslashes are escapes in NODE_OPTIONS
  })
  it('keeps any NODE_OPTIONS the user already had', () => {
    expect(devServerEnv(5412, path.resolve('electron/port-guard.cjs'), { NODE_OPTIONS: '--max-old-space-size=4096' }).NODE_OPTIONS).toMatch(/^--max-old-space-size=4096 --require /)
  })
  it('does not load a guard that does not exist, which would break every Node process', () => {
    const env = devServerEnv(5412, '/nonexistent/port-guard.cjs', {})
    expect(env.NODE_OPTIONS).toBeUndefined(); expect(env.PORT).toBe('5412')
    expect(devServerEnv(5412, undefined, {}).NODE_OPTIONS).toBeUndefined()
  })
  it('quotes a guard path containing spaces or backslashes', () => {
    const dir = tmpDir('tuska-guard path-'); made.push(dir); const file = path.join(dir, 'port-guard.cjs'); fs.writeFileSync(file, '')
    expect(devServerEnv(5412, file, {}).NODE_OPTIONS).toBe(`--require "${file.replace(/(["\\])/g, '\\$1')}"`)
  })
  it('explains the port, the automatic move, the no-source-edits rule and the project’s scripts', () => {
    const dir = tmpDir('tuska-note-'); made.push(dir)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { vite: '*' }, scripts: { 'serve:python': 'vite --port 8081', build: 'vite build' } }))
    const note = devServerNote(dir, 5412)
    expect(note).toContain('own dev-server port: 5412')
    expect(note).toContain('PORT and TUSKA_PORT')
    expect(note).toContain('http://localhost:5412/')
    expect(note).toMatch(/Never edit tracked files/)
    expect(note).toContain('This looks like a Vite project. Scripts that start a dev server: serve:python.')
  })
  it('still gives the port for a project that is not a recognised web app', () => {
    const dir = tmpDir('tuska-note2-'); made.push(dir); fs.writeFileSync(path.join(dir, 'package.json'), '{}')
    const note = devServerNote(dir, 5500)
    expect(note).toContain('5500'); expect(note).not.toContain('This looks like')
  })
})
