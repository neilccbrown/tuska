import { ref } from 'vue'
import { platform } from '../platform'
import { projects } from './store'
import { isBusy } from './taskState'

/** Dogfood mode: the app runs from its own checkout and can update and restart itself (see electron/dogfood.ts). */
export const dogfoodEnabled = ref(false)
export const dogfoodState = ref<{ phase: 'idle' | 'working' | 'restarting' | 'error'; message?: string }>({ phase: 'idle' })

/** When the checkout was last updated and how many commits it is behind upstream (null until known). */
export const dogfoodStatus = ref<{ updatedAt: string; behind: number | null } | null>(null)

/** A newer release than the one running (Electron, not dogfood), or null. */
export const availableUpdate = ref<{ version: string; url: string } | null>(null)

export async function refreshDogfoodStatus() {
  try { dogfoodStatus.value = (await platform.dogfoodStatus?.()) ?? null } catch { /* keep the last known status */ }
}

export async function initDogfood() {
  // After a restart the page can reload while the server is still coming back up, so a failed lookup is retried
  // rather than treated as "not dogfood mode" (which would hide the button for good).
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const info = await platform.getAppInfo()
      dogfoodEnabled.value = !!info?.dogfood && !!platform.dogfoodUpdate
      if (dogfoodEnabled.value) { void refreshDogfoodStatus(); setInterval(refreshDogfoodStatus, 5 * 60_000) }
      else if (platform.checkForUpdate) {
        const check = async () => { try { availableUpdate.value = await platform.checkForUpdate!() } catch { /* try again later */ } }
        void check(); setInterval(check, 60 * 60_000)
      }
      return
    } catch {
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
}

/**
 * Agent processes a restart would kill: working, or paused on an approval. A task still cloning or setting up is
 * 'running' too but has no agent yet, so it doesn't count. (Their sessions can be resumed afterwards.)
 */
export const busyAgentCount = () => projects.value.reduce((n, p) => n + p.tasks.filter((t) => !t.archived && t.checkout?.state === 'ready' && isBusy(t)).length, 0)

const short = (sha: string) => sha.slice(0, 7)

export async function dogfoodUpdate() {
  if (dogfoodState.value.phase === 'working' || dogfoodState.value.phase === 'restarting') return
  dogfoodState.value = { phase: 'working', message: 'Pulling the latest version…' }
  try {
    const r = await platform.dogfoodUpdate!()
    const what = r.updated ? `Updated ${short(r.before)} → ${short(r.after)}${r.installed ? ' (reinstalled dependencies)' : ''}` : `Already up to date at ${short(r.after)}`
    dogfoodState.value = { phase: 'restarting', message: `${what}. Restarting…` }
    // Vite reloads the page once its server is back. Until then, the reconnected event stream says the backend is up.
    const off = platform.onAgentsSync?.(() => {
      off?.()
      dogfoodState.value = { phase: 'idle', message: `${what}. Restarted.` }
      void refreshDogfoodStatus()
    })
  } catch (e) {
    dogfoodState.value = { phase: 'error', message: e instanceof Error ? e.message : String(e) }
  }
}
