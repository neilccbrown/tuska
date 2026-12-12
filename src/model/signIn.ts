/**
 * Remote mode (docs/remote.md): the dev backend asks for a password before it answers anything. These talk to its
 * /api/auth routes. A backend that has no such route (the desktop app, a static copy of the page) means no sign-in is needed.
 */
const HEADERS = { 'x-tuska': '1', 'content-type': 'application/json' }

/** Whether the page must show the sign-in form before the app can start. */
export async function signInNeeded(): Promise<boolean> {
  if (window.electronAPI) return false
  try {
    const r = await fetch('/api/auth/status', { headers: HEADERS })
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return false
    const s = await r.json()
    return !!s.required && !s.authenticated
  } catch { return false }
}

export type SignInResult = { ok: true } | { ok: false; reason: 'wrong' | 'throttled' | 'error'; retryAfterSec?: number }

export async function signIn(password: string): Promise<SignInResult> {
  try {
    const r = await fetch('/api/auth/login', { method: 'POST', headers: HEADERS, body: JSON.stringify({ password }) })
    if (r.ok) return { ok: true }
    if (r.status === 401) return { ok: false, reason: 'wrong' }
    if (r.status === 429) return { ok: false, reason: 'throttled', retryAfterSec: (await r.json().catch(() => ({}))).retryAfterSec }
  } catch { /* falls through */ }
  return { ok: false, reason: 'error' }
}

export async function signOut(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', headers: HEADERS }).catch(() => undefined)
}
