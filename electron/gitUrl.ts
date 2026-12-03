/**
 * Which Git remotes a task may be cloned from.
 *
 * Only `https://`, `ssh://` and scp-style (`git@host:owner/repo.git`) URLs are accepted. Git itself also understands
 * local paths, `file://`, `git://` (unauthenticated and unencrypted) and transport helpers such as `ext::`; none of
 * those are needed to work on a hosted repository, and a local path would let a task read any repository on the machine.
 *
 * Setting TUSKA_ALLOW_LOCAL_GIT=1 additionally allows `file://` URLs and absolute paths. It exists for the tests, which
 * clone fixture repositories from disk, and is not something the app sets itself.
 */
const HOST = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\])$/
const SCP_STYLE = /^([A-Za-z0-9_][A-Za-z0-9._-]*)@([A-Za-z0-9][A-Za-z0-9.-]*):(?!\/\/)\S+$/

export function isAllowedGitUrl(url: string, env: NodeJS.ProcessEnv = process.env): boolean {
  // Never a command-line option, and never anything that could be split into several arguments.
  if (!url || url.startsWith('-') || /[\s\0]/.test(url)) return false
  if (SCP_STYLE.test(url)) return true
  if (env.TUSKA_ALLOW_LOCAL_GIT === '1' && (/^file:\/\//i.test(url) || url.startsWith('/'))) return true
  if (!/^(?:https|ssh):\/\//i.test(url)) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  // A leading dash in the user or host part could be read by ssh as an option (-oProxyCommand=...).
  return HOST.test(u.hostname) && !u.username.startsWith('-')
}
