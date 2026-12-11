import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { symlinkIt, tmpDir } from './helpers'

const GUARD = path.resolve('electron/port-guard.cjs')
const { RULES, rewriteArgs, withPort } = createRequire(import.meta.url)(GUARD) as {
  RULES: { name: string; script: RegExp }[]
  rewriteArgs: (rule: unknown, script: string, args: string[], port: number) => string[] | null
  withPort: (v: string, p: number) => string
}
const rule = (name: string) => RULES.find((r) => r.name === name)!
const rw = (name: string, script: string, args: string[], port = 5412) => rewriteArgs(rule(name), script, args, port)

describe('rewriting a dev server’s port', () => {
  describe('vite', () => {
    const s = '/p/node_modules/vite/bin/vite.js'
    it('replaces a hard-coded --port, as in `vite --port 8081`', () => {
      expect(rw('vite', s, ['--port', '8081'])).toEqual(['--port', '5412', '--strictPort'])
    })
    it('replaces --port=8081', () => expect(rw('vite', s, ['--port=8081'])).toEqual(['--port=5412', '--strictPort']))
    it('adds a port when the script gives none', () => expect(rw('vite', s, [])).toEqual(['--port', '5412', '--strictPort']))
    it('keeps the other arguments and their order', () => {
      expect(rw('vite', s, ['--mode', 'e2e', '--port', '8081', '--host'])).toEqual(['--mode', 'e2e', '--port', '5412', '--host', '--strictPort'])
    })
    it('does not duplicate --strictPort', () => {
      expect(rw('vite', s, ['--port', '1', '--strictPort'])).toEqual(['--port', '5412', '--strictPort'])
    })
    it('serves for dev, serve, preview and a root folder', () => {
      for (const a of [['dev'], ['serve'], ['preview'], ['./app']]) expect(rw('vite', s, a)).not.toBeNull()
    })
    it.each([['build'], ['optimize'], ['build', '--mode', 'production']])('leaves `vite %s` alone', (...a) => {
      expect(rw('vite', s, a.flat())).toBeNull()
    })
    it('rewrites every --port when given twice', () => {
      expect(rw('vite', s, ['--port', '1', '--port', '2'])).toEqual(['--port', '5412', '--port', '5412', '--strictPort'])
    })
    it('does not treat a value after -- as a subcommand', () => {
      expect(rw('vite', s, ['--', 'build'])).not.toBeNull()
    })
  })

  it('next: -p or --port, on dev/start only', () => {
    const s = '/p/node_modules/next/dist/bin/next'
    expect(rw('next', s, ['dev', '-p', '3000'])).toEqual(['dev', '-p', '5412'])
    expect(rw('next', s, ['start'])).toEqual(['start', '--port', '5412'])
    expect(rw('next', s, ['build'])).toBeNull()
  })
  it('serve: -l with a port or an endpoint', () => {
    const s = '/p/node_modules/serve/build/main.js'
    expect(rw('serve', s, ['-l', '8081', '--no-etag', 'dir'])).toEqual(['-l', '5412', '--no-etag', 'dir'])
    expect(rw('serve', s, ['--listen', 'tcp://0.0.0.0:8081'])).toEqual(['--listen', 'tcp://0.0.0.0:5412'])
    expect(rw('serve', s, ['dist'])).toEqual(['dist', '--listen', '5412'])
  })
  it('webpack: serve only', () => {
    const s = '/p/node_modules/webpack-cli/bin/cli.js'
    expect(rw('webpack', s, ['serve', '--port', '9000'])).toEqual(['serve', '--port', '5412'])
    expect(rw('webpack', s, ['--mode', 'production'])).toBeNull()
    expect(rw('webpack', '/p/node_modules/webpack-dev-server/bin/webpack-dev-server.js', [])).toEqual(['--port', '5412'])
  })
  it('vue-cli-service, ng, astro, nuxt and parcel start servers with their own subcommands', () => {
    expect(rw('vue-cli-service', '/p/node_modules/@vue/cli-service/bin/vue-cli-service.js', ['serve'])).toEqual(['serve', '--port', '5412'])
    expect(rw('vue-cli-service', '/p/x/vue-cli-service.js', ['build'])).toBeNull()
    expect(rw('ng', '/p/node_modules/@angular/cli/bin/ng.js', ['serve', '--port', '4200'])).toEqual(['serve', '--port', '5412'])
    expect(rw('astro', '/p/node_modules/astro/astro.js', ['dev'])).toEqual(['dev', '--port', '5412'])
    expect(rw('nuxt', '/p/node_modules/nuxi/bin/nuxi.mjs', ['dev', '-p', '3000'])).toEqual(['dev', '-p', '5412'])
    expect(rw('parcel', '/p/node_modules/parcel/lib/bin.js', ['index.html'])).toEqual(['index.html', '--port', '5412'])
    expect(rw('parcel', '/p/node_modules/parcel/lib/bin.js', ['build', 'index.html'])).toBeNull()
  })
  it('leaves a value it cannot make sense of alone', () => {
    expect(withPort('unix:/tmp/sock', 5412)).toBe('unix:/tmp/sock')
    expect(withPort('8081', 5412)).toBe('5412')
    expect(withPort('0.0.0.0:8081', 5412)).toBe('0.0.0.0:5412')
  })
})

describe('which scripts are recognised', () => {
  const matches = (script: string) => RULES.find((r) => r.script.test(script))?.name
  it.each([
    ['/p/node_modules/.bin/vite', 'vite'], ['/p/node_modules/vite/bin/vite.js', 'vite'], ['C:\\p\\node_modules\\vite\\bin\\vite.js', 'vite'],
    ['/p/node_modules/next/dist/bin/next', 'next'], ['/p/node_modules/.bin/serve', 'serve'],
    ['/p/node_modules/@vue/cli-service/bin/vue-cli-service.js', 'vue-cli-service'],
  ])('%s is %s', (s, name) => expect(matches(s)).toBe(name))
  it.each(['/usr/local/bin/npm', '/p/node_modules/typescript/bin/tsc', '/p/node_modules/vite-plugin-foo/index.js', '/p/node_modules/.bin/vitest', '/p/server.js', '/usr/lib/node_modules/serverless/bin/serverless'])(
    'does not mistake %s for a dev server', (s) => expect(matches(s)).toBeUndefined())
})

describe('loaded into a real Node process through NODE_OPTIONS', () => {
  // A stand-in "vite" that just reports the arguments it was started with.
  const root = tmpDir('tuska-guard-')
  const bin = path.join(root, 'node_modules', 'vite', 'bin'); fs.mkdirSync(bin, { recursive: true })
  const fakeVite = path.join(bin, 'vite.js'); fs.writeFileSync(fakeVite, 'console.log(JSON.stringify(process.argv.slice(2)))')
  const other = path.join(root, 'tool.js'); fs.writeFileSync(other, 'console.log(JSON.stringify(process.argv.slice(2)))')
  // As devServerEnv writes it: backslashes (Windows paths) are escapes inside NODE_OPTIONS.
  const requireOption = (guard: string) => `--require "${guard.replace(/\\/g, '\\\\')}"`
  const run = (file: string, args: string[], env: Record<string, string> = {}, guard = GUARD) => {
    const r = execFileSync(process.execPath, [file, ...args], { env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: requireOption(guard), ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(r.trim().split('\n').pop()!)
  }

  it('moves the dev server to the task’s port', () => {
    expect(run(fakeVite, ['--port', '8081'], { TUSKA_PORT: '5412' })).toEqual(['--port', '5412', '--strictPort'])
  })
  it('does nothing without TUSKA_PORT', () => {
    expect(run(fakeVite, ['--port', '8081'])).toEqual(['--port', '8081'])
  })
  it.each(['abc', '0', '80', '70000', '5412.5', ''])('ignores an invalid TUSKA_PORT (%j)', (bad) => {
    expect(run(fakeVite, ['--port', '8081'], { TUSKA_PORT: bad })).toEqual(['--port', '8081'])
  })
  it('leaves other programs completely alone', () => {
    expect(run(other, ['--port', '8081'], { TUSKA_PORT: '5412' })).toEqual(['--port', '8081'])
  })
  it('works when the guard lives in a folder whose name contains a space', () => {
    const spaced = path.join(root, 'Application Support'); fs.mkdirSync(spaced)
    const copy = path.join(spaced, 'port-guard.cjs'); fs.copyFileSync(GUARD, copy)
    expect(run(fakeVite, [], { TUSKA_PORT: '5412' }, copy)).toEqual(['--port', '5412', '--strictPort'])
  })
  symlinkIt('works through a symlink, which is how node_modules/.bin/vite is launched', () => {
    const link = path.join(root, 'vite-link'); fs.symlinkSync(fakeVite, link)
    expect(run(link, ['--port', '1'], { TUSKA_PORT: '5412' })).toEqual(['--port', '5412', '--strictPort'])
  })
  it('prints a one-line notice naming the old and new port', () => {
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
    const r = spawnSync(process.execPath, [fakeVite, '--port', '8081'], { env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: requireOption(GUARD), TUSKA_PORT: '5412' }, encoding: 'utf8' })
    expect(r.stderr.trim().split('\n')).toEqual(["[tuska] vite will listen on port 5412 (not 8081), this task's own port"])
  })
})
