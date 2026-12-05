
/** Accepts https/http/ssh/git URLs, scp-style `git@host:owner/repo`, and local `file:///path` repositories. */
export function isValidGitUrl(url: string): boolean {
  return (
    /^(https?|ssh|git):\/\/[^\s/]+\/\S+$/.test(url) ||
    /^[\w.-]+@[\w.-]+:\S+$/.test(url) ||
    /^file:\/\/\/\S+$/.test(url) // a local repository
  )
}

/**
 * True for remotes on a server (https, ssh or scp-style), as opposed to a local path. Only these can have status figures,
 * but whether the host is one we can query (GitHub, GitLab) is decided by the backend, which reports `unsupported` if not.
 */
export function isRemoteUrl(url: string | undefined): boolean {
  if (!url) return false
  const u = url.trim()
  return /^(?:https?|ssh):\/\/[^\s/]+\/[^\s/]+\/\S+$/i.test(u) || /^[\w.-]+@[\w.-]+:(?!\/\/)[^\s/]+\/\S+$/.test(u)
}

/** Derives a display name from a Git URL, e.g. ".../Strype.git" -> "Strype". */
export function projectNameFromUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? url
  return last.replace(/\.git$/, '') || url
}
