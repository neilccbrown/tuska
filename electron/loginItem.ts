/**
 * Windows only reopens apps that ask for it, so while Tuska is running it is registered to start at sign-in. A deliberate
 * quit removes that again; a shutdown or restart (the window's session-end) leaves it, so Tuska comes back, and only then.
 */
export interface LoginItemApp { setLoginItemSettings(settings: { openAtLogin: boolean }): void }

export function reopenAtSignIn(app: LoginItemApp, opts: { platform?: NodeJS.Platform; packaged: boolean }) {
  let sessionEnding = false
  const set = (on: boolean) => {
    if ((opts.platform ?? process.platform) === 'win32' && opts.packaged) app.setLoginItemSettings({ openAtLogin: on })
  }
  return {
    /** Tuska is running: register it. */
    started: () => set(true),
    /** The operating system is ending the session (shutdown, restart or sign-out). */
    sessionEnded: () => { sessionEnding = true },
    /** About to quit: unregister, unless the system is the one ending things. */
    quitting: () => { if (!sessionEnding) set(false) },
  }
}
