export const DEFAULT_GIT_URL = 'https://github.com/neilccbrown/Strype.git'

/** Accepts https/http/ssh/git URLs and scp-style `git@host:owner/repo`. */
export function isValidGitUrl(url: string): boolean {
  return /^(https?|ssh|git):\/\/[^\s/]+\/\S+$/.test(url) || /^[\w.-]+@[\w.-]+:\S+$/.test(url)
}

/** Derives a display name from a Git URL, e.g. ".../Strype.git" -> "Strype". */
export function projectNameFromUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? url
  return last.replace(/\.git$/, '') || url
}
