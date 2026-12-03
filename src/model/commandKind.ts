/** A rough guess at what a shell command does, inferred from the programs it runs. Used only to colour tool chips. */
export type CommandKind = 'read' | 'search' | 'write' | 'run'

const READ = new Set(['cat', 'head', 'tail', 'less', 'more', 'sed', 'awk', 'wc', 'sort', 'uniq', 'cut', 'jq', 'diff', 'stat', 'file', 'du', 'df', 'pwd', 'echo', 'printf', 'which', 'env', 'date', 'basename', 'dirname', 'realpath', 'tr', 'column', 'nl', 'od', 'xxd'])
const SEARCH = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'find', 'fd', 'ls', 'tree', 'locate', 'ripgrep'])
const WRITE = new Set(['rm', 'rmdir', 'mv', 'cp', 'mkdir', 'touch', 'tee', 'chmod', 'chown', 'ln', 'truncate', 'patch', 'dd', 'install'])
const GIT_READ = new Set(['status', 'diff', 'log', 'show', 'blame', 'branch', 'ls-files', 'grep', 'rev-parse', 'remote', 'describe', 'shortlog'])
const GIT_WRITE = new Set(['add', 'commit', 'checkout', 'switch', 'restore', 'reset', 'merge', 'rebase', 'push', 'pull', 'stash', 'cherry-pick', 'rm', 'mv', 'apply', 'clean', 'tag', 'revert'])

const rank: Record<CommandKind, number> = { run: 0, read: 1, search: 2, write: 3 }

function classifySegment(seg: string): CommandKind | undefined {
  const words = seg.trim().split(/\s+/).filter(Boolean)
  while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || ['sudo', 'time', 'command', 'nohup'].includes(words[0]))) words.shift()
  if (!words.length) return undefined
  const prog = words[0].split('/').pop() as string
  if (prog === 'cd' || prog === 'export' || prog === 'set') return undefined
  const args = words.slice(1)
  if (prog === 'sed') return args.some((a) => /^-[A-Za-z]*i/.test(a) || a === '--in-place' || a.startsWith('--in-place=')) ? 'write' : 'read'
  if (prog === 'git') {
    const sub = args.find((a) => !a.startsWith('-'))
    if (sub === 'grep') return 'search'
    if (sub && GIT_READ.has(sub)) return 'read'
    if (sub && GIT_WRITE.has(sub)) return 'write'
    return 'run'
  }
  if (prog === 'find' && args.some((a) => ['-delete', '-exec', '-execdir'].includes(a))) return 'write'
  if (WRITE.has(prog)) return 'write'
  if (SEARCH.has(prog)) return 'search'
  if (READ.has(prog)) return 'read'
  return 'run'
}

/** The most "impactful" kind among the commands in a pipeline/list wins: write > search > read > other. */
export function classifyCommand(command: string): CommandKind {
  // A redirect into a file writes, unless it only discards output or merges streams (2>&1, >/dev/null).
  const cleaned = command.replace(/\d*>&\d+/g, '').replace(/\d*>>?\s*\/dev\/null/g, '')
  const redirects = /(^|[^<>=-])>>?\s*[^\s>&]/.test(cleaned)
  let best: CommandKind = redirects ? 'write' : 'run'
  let seen = redirects
  for (const seg of cleaned.split(/&&|\|\||[;|\n]/)) {
    const k = classifySegment(seg)
    if (!k) continue
    if (!seen || rank[k] > rank[best]) best = k
    seen = true
  }
  return best
}
