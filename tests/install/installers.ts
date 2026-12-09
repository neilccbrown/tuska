import { expect } from '@playwright/test'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

/** What the tests need of a system's package: the Windows installer, or the .deb. */
export interface Installer {
  /** Installs over whatever is there, as a person running the download would. */
  install(file: string): Promise<void>
  /** Whether installing closes a copy that is open, or leaves it running on what it had loaded. */
  closesRunningApp: boolean
  /** The installed program. */
  exe: string
  /** Checks everything the package puts on the system for this version. */
  expectInstalled(version: string): void
  /** Removes it, and checks that nothing of the program is left. */
  uninstall(): Promise<void>
}

const run = (command: string, args: string[]) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

/** Without blocking: the test must still answer an app it started, which an installer may be asking to close. */
const runAsync = (command: string, args: string[], opts: { windowsVerbatimArguments?: boolean } = {}) =>
  promisify(execFile)(command, args, { ...opts, maxBuffer: 16 * 1024 * 1024, timeout: 5 * 60_000 })

const powershell = (script: string) => run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]).trim()

interface Entry { DisplayName: string; DisplayVersion: string; QuietUninstallString: string }

/** What "Installed apps" in Windows settings would list. */
function windowsEntries(): Entry[] {
  const out = powershell(`@(Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object DisplayName -like 'Tuska*' | Select-Object DisplayName, DisplayVersion, QuietUninstallString) | ConvertTo-Json`)
  return out ? [JSON.parse(out)].flat() : []
}

function windows(): Installer {
  // Somewhere other than the default, with spaces, to see that an upgrade stays where the person put it.
  const dir = path.join(process.env.RUNNER_TEMP!, 'Tuska upgraded here')
  const exe = path.join(dir, 'Tuska.exe')
  const shortcuts = [
    path.join(process.env.APPDATA!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Tuska.lnk'),
    path.join(process.env.USERPROFILE!, 'Desktop', 'Tuska.lnk'),
  ]
  let installed = false
  return {
    exe,
    closesRunningApp: true,
    async install(file) {
      // /D must come last and unquoted, even with spaces in it. Only the first install is told where.
      await runAsync(path.resolve(file), installed ? ['/S'] : ['/S', `/D=${dir}`], { windowsVerbatimArguments: true })
      installed = true
    },
    expectInstalled(version) {
      expect(fs.existsSync(exe), exe).toBe(true)
      expect(windowsEntries().map((e) => e.DisplayVersion)).toEqual([version]) // one entry: not a second copy
      for (const link of shortcuts) {
        expect(powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut('${link}').TargetPath`), link).toBe(exe)
      }
    },
    async uninstall() {
      const [entry] = windowsEntries()
      execFileSync(entry.QuietUninstallString, { shell: true, stdio: 'inherit' })
      // The uninstaller carries on from a copy of itself after the command returns.
      await expect.poll(() => [exe, ...shortcuts].filter((f) => fs.existsSync(f)), { timeout: 60_000 }).toEqual([])
      await expect.poll(windowsEntries, { timeout: 60_000 }).toEqual([])
    },
  }
}

function debian(): Installer {
  const exe = '/opt/Tuska/tuska'
  const desktop = '/usr/share/applications/tuska.desktop'
  const status = () => {
    try { return run('dpkg-query', ['-W', '-f=${Status}|${Version}', 'tuska']) } catch { return 'not installed' }
  }
  return {
    exe,
    closesRunningApp: false,
    // Without --allow-downgrades, so apt refuses if the new version does not sort after the old.
    async install(file) {
      const args = ['apt-get', 'install', '-y', path.resolve(file)]
      try { await runAsync('sudo', args) } catch {
        await runAsync('sudo', ['apt-get', 'update'])
        await runAsync('sudo', args)
      }
    },
    expectInstalled(version) {
      expect(status()).toBe(`install ok installed|${version.replace('-', '~')}`) // "~" sorts a candidate before its release
      expect(fs.realpathSync('/usr/bin/tuska')).toBe(exe)
      expect(fs.readFileSync(desktop, 'utf8')).toContain(`Exec=${exe}`)
    },
    async uninstall() {
      run('sudo', ['apt-get', 'remove', '-y', 'tuska'])
      expect(status()).not.toContain('ok installed')
      for (const f of [exe, '/usr/bin/tuska', desktop]) expect(fs.existsSync(f), f).toBe(false)
    },
  }
}

export function installer(): Installer {
  if (process.platform === 'win32') return windows()
  if (process.platform === 'linux') return debian()
  throw new Error('There are installer tests for Windows and Linux only')
}
