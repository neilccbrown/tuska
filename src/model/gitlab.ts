import { ref } from 'vue'
import { platform } from '../platform'
import { projects, refreshStats } from './store'

/** The GitLab (`https://host`) whose sign-in dialog is open, if any. */
export const gitlabSignInFor = ref<string>()

/** Goes up each time a GitLab sign-in starts or stops working, so open lists can load again with the new access. */
export const gitlabSignIns = ref(0)

/** True where the app can sign in to GitLab itself (the desktop app, or the browser with the dev backend). */
export const canSignInToGitLab = () => !!platform.gitlabSignIn

/** Opens the sign-in dialog for the GitLab at `base`. */
export function openGitLabSignIn(base: string) {
  if (canSignInToGitLab()) gitlabSignInFor.value = base
}

/** After signing in or out: every project's figures, and any open list, are fetched again with the new access. */
export function gitlabAccessChanged() {
  gitlabSignIns.value++
  for (const p of projects.value) void refreshStats(p.id)
}

export { applicationsPage, signInHostIn } from './gitlabHost'
