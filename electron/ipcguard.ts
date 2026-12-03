import { fileURLToPath } from 'node:url'

/**
 * True if `frameUrl` is the app's own page: the built `index.html` (the same file, ignoring any #hash or ?query), or,
 * when running against a dev server, a page on that server's origin. Every IPC handler can start agents and shell
 * commands, so only our own top-level page may call them, never an iframe or a page the window navigated to.
 */
export function isTrustedFrameUrl(frameUrl: string | undefined, appIndexPath: string, devServerUrl?: string): boolean {
  if (!frameUrl) return false
  let u: URL
  try { u = new URL(frameUrl) } catch { return false }
  if (devServerUrl) {
    try { return u.origin === new URL(devServerUrl).origin } catch { return false }
  }
  if (u.protocol !== 'file:') return false
  try {
    const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
    return same(fileURLToPath(u), appIndexPath)
  } catch { return false }
}

/** The parts of an IPC event the check needs (a structural subset of Electron's IpcMainInvokeEvent). */
export interface SenderEvent {
  sender: { mainFrame: unknown }
  senderFrame?: { url: string } | null
}

/** True only for a call from the top-level frame of the app's own page. `senderFrame` is null if its frame is gone. */
export function isTrustedSender(e: SenderEvent, appIndexPath: string, devServerUrl?: string): boolean {
  const frame = e.senderFrame
  return !!frame && frame === e.sender.mainFrame && isTrustedFrameUrl(frame.url, appIndexPath, devServerUrl)
}
