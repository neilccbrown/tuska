import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { scriptBin } from './scriptBin'

/** The folder `npm install -g --prefix` puts commands in. */
export const npmBinDir = (prefix: string) => (process.platform === 'win32' ? prefix : path.join(prefix, 'bin'))

/**
 * Packs and globally installs (under `root`/prefix) a package whose command `name` runs `fixture`, as `npm install -g`
 * does for the real agents. On Windows that leaves a .cmd file on the PATH. `native` is for Claude Code, whose package
 * holds a program rather than a script.
 */
export function npmGlobalInstall(root: string, name: string, fixture: string, native = false) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  const source = path.resolve('tests/fixtures', fixture)
  fs.writeFileSync(path.join(dir, 'cli.mjs'), `#!/usr/bin/env node\nimport ${JSON.stringify(pathToFileURL(source).href)}\n`, { mode: 0o755 })
  let bin = 'cli.mjs'
  if (native && process.platform === 'win32') { bin = `${name}.exe`; fs.copyFileSync(scriptBin(source), path.join(dir, bin)) }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `tuska-fake-${name}`, version: '1.0.0', bin: { [name]: bin } }))
  const tarball = execSync('npm pack --silent', { cwd: dir, encoding: 'utf8' }).trim()
  execSync(`npm install --global --offline --no-audit --no-fund --prefix "${path.join(root, 'prefix')}" "${path.join(dir, tarball)}"`, { stdio: 'pipe' })
}
