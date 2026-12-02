export const DEFAULT_GIT_URL = 'https://github.com/neilccbrown/Strype.git'

/** Accepts https/http/ssh/git URLs and scp-style `git@host:owner/repo`. */
export function isValidGitUrl(url: string): boolean {
  return /^(https?|ssh|git):\/\/[^\s/]+\/\S+$/.test(url) || /^[\w.-]+@[\w.-]+:\S+$/.test(url)
}

/** True for github.com remotes; only those have status figures. Mirrors electron/github.ts. */
export function parseGitHubUrl(url: string | undefined): boolean {
  if (!url) return false
  const u = url.trim()
  return /^https?:\/\/(?:[^@/]+@)?github\.com\/[\w.-]+\/[\w.-]+?(?:\.git)?\/?$/i.test(u) || /^(?:ssh:\/\/)?git@github\.com[:/][\w.-]+\/[\w.-]+?(?:\.git)?\/?$/i.test(u)
}

/** Derives a display name from a Git URL, e.g. ".../Strype.git" -> "Strype". */
export function projectNameFromUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? url
  return last.replace(/\.git$/, '') || url
}
