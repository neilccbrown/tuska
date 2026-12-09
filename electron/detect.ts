/**
 * Working out which Git host a remote URL belongs to, so status and issues can be fetched through the right API.
 * github.com and gitlab.com are recognised by name; any other host (a self-hosted GitLab) is recognised by asking it
 * (`GET /api/v4/version`), so users never have to configure anything.
 */
import { parseGitHubRepo } from './github'

export type ForgeId = 'github' | 'gitlab'

/**
 * GitLab support is on unless TUSKA_GITLAB=0. While it is off nothing is recognised as GitLab (and no host is probed).
 * It has not yet been checked against a real private instance, and some parts were reverted while it was parked:
 * `glab` in the agent's environment allowlist (env.ts) and sandbox exclusions (agent.ts), the README mentions (including
 * the one-off probe request), and the GitLab URL in the new-project dialog's help text. See docs/PARKED_WORK.md.
 */
export const features = { gitlab: process.env.TUSKA_GITLAB !== '0' }

/** A remote URL split into the pieces the APIs need. */
export interface Remote {
  /** Where its web API lives: `https://host[:port]` (ssh remotes are assumed to be served over https on the same host). */
  base: string
  /** Hostname without a port, e.g. what `glab --hostname` expects. */
  host: string
  /** Namespace and project, e.g. "group/sub/project". GitLab allows nested groups, so there can be more than two segments. */
  path: string
}

// `.` and `..` match the character class but would be path segments in an API URL.
const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/

/** Splits an https, http, ssh:// or scp-style remote into host and project path. Returns undefined for anything else. */
export function parseRemote(url: string | undefined): Remote | undefined {
  if (!url) return undefined
  const u = url.trim()
  let scheme: string, authority: string, rest: string
  let m = /^(https?):\/\/(?:[^@/]+@)?([^/@]+)\/(.+)$/i.exec(u)
  if (m) [, scheme, authority, rest] = m
  else if ((m = /^ssh:\/\/(?:[^@/]+@)?([^/@]+)\/(.+)$/i.exec(u))) { scheme = 'https'; authority = m[1].replace(/:\d+$/, ''); rest = m[2] }
  else if ((m = /^[\w.-]+@([\w.-]+):(?!\/\/)(.+)$/.exec(u))) { scheme = 'https'; authority = m[1]; rest = m[2] }
  else return undefined
  const [hostPart, port] = authority.split(':')
  if (!HOST.test(hostPart) || (port !== undefined && !/^\d{1,5}$/.test(port))) return undefined
  const segments = rest.replace(/\/+$/, '').replace(/\.git$/i, '').split('/')
  if (segments.length < 2 || !segments.every((s) => SEGMENT.test(s))) return undefined
  const host = hostPart.toLowerCase()
  return { base: `${scheme.toLowerCase()}://${host}${port ? `:${port}` : ''}`, host, path: segments.join('/') }
}

/** How long each kind of answer is remembered: a GitLab is one for good, a non-GitLab for a while, an unreachable host only briefly. */
export const REMEMBER_MS = { yes: Infinity, no: 10 * 60_000, unreachable: 30_000 }
const PROBE_TIMEOUT_MS = 5000

type Probe = 'yes' | 'no' | 'unreachable'
const known = new Map<string, { at: number; p: Promise<Probe>; result?: Probe }>()

/** Asks a host whether it is a GitLab. Never follows redirects, so a URL cannot steer the request elsewhere. */
async function probeGitLab(base: string): Promise<Probe> {
  try {
    const res = await fetch(`${base}/api/v4/version`, {
      headers: { accept: 'application/json', 'user-agent': 'tuska' },
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    const body: any = await res.json().catch(() => undefined)
    // Anonymous requests get the version on open instances and exactly this 401 on the rest; other servers answer differently.
    if (res.status === 200 && typeof body?.version === 'string' && typeof body?.revision === 'string') return 'yes'
    if (res.status === 401 && body?.message === '401 Unauthorized') return 'yes'
    return 'no'
  } catch { return 'unreachable' }
}

/** Forgets what was learned about hosts (for tests). */
export function forgetHosts() { known.clear() }

/** True if the remote's host is a GitLab. Remembered per host, including "no"; an unreachable host is retried soon. */
export async function isGitLabHost(remote: Remote): Promise<boolean> {
  const hit = known.get(remote.base)
  if (hit && (hit.result === undefined || Date.now() - hit.at < REMEMBER_MS[hit.result])) return (await hit.p) === 'yes'
  const entry: { at: number; p: Promise<Probe>; result?: Probe } = { at: Date.now(), p: probeGitLab(remote.base) }
  known.set(remote.base, entry)
  entry.p.then((r) => { entry.result = r; entry.at = Date.now() })
  return (await entry.p) === 'yes'
}

/** Which host a repository URL lives on, or undefined if it is a local path or a kind of host we cannot query. */
export async function detectForge(url: string | undefined): Promise<ForgeId | undefined> {
  if (parseGitHubRepo(url)) return 'github'
  const remote = parseRemote(url)
  if (!features.gitlab || !remote || remote.host === 'github.com') return undefined
  if (remote.host === 'gitlab.com') return 'gitlab'
  return (await isGitLabHost(remote)) ? 'gitlab' : undefined
}
