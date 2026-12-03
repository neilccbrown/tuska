/**
 * A one-line, plain-English account of what a Bash call did. Claude supplies a `description` with most Bash
 * calls, which is used verbatim; otherwise this falls back to a best-effort reading of the command itself.
 */
const VERBS: Record<string, (args: string[]) => string> = {
  ls: (a) => `List files${target(a)}`,
  cat: (a) => `Show ${a.filter(isArg).join(', ') || 'input'}`,
  cd: (a) => `Change directory to ${a[0] ?? '~'}`,
  pwd: () => 'Print the working directory',
  mkdir: (a) => `Create directory ${a.filter(isArg).join(', ')}`,
  rm: (a) => `Delete ${a.filter(isArg).join(', ')}`,
  mv: (a) => `Move ${a.filter(isArg).join(' → ')}`,
  cp: (a) => `Copy ${a.filter(isArg).join(' → ')}`,
  touch: (a) => `Create ${a.filter(isArg).join(', ')}`,
  grep: (a) => `Search for ${a.find(isArg) ?? 'text'}${a.filter(isArg).length > 1 ? ` in ${a.filter(isArg).slice(1).join(', ')}` : ''}`,
  rg: (a) => `Search for ${a.find(isArg) ?? 'text'}${a.filter(isArg).length > 1 ? ` in ${a.filter(isArg).slice(1).join(', ')}` : ''}`,
  find: (a) => `Find files${target(a)}`,
  head: (a) => `Show the start of ${a.filter(isArg).join(', ')}`,
  tail: (a) => `Show the end of ${a.filter(isArg).join(', ')}`,
  curl: (a) => `Fetch ${a.find((x) => /^https?:/.test(x)) ?? 'a URL'}`,
  echo: () => 'Print text',
  chmod: (a) => `Change permissions of ${a.filter(isArg).slice(1).join(', ')}`,
  node: (a) => `Run Node script ${a.find(isArg) ?? ''}`.trim(),
  python: (a) => `Run Python script ${a.find(isArg) ?? ''}`.trim(),
  python3: (a) => `Run Python script ${a.find(isArg) ?? ''}`.trim(),
  make: (a) => `Run make ${a.find(isArg) ?? ''}`.trim(),
  npx: (a) => `Run ${a.find(isArg) ?? 'a package'} via npx`,
}
const isArg = (s: string) => !s.startsWith('-')
const target = (a: string[]) => (a.find(isArg) ? ` in ${a.find(isArg)}` : '')

const GIT: Record<string, string> = {
  status: 'Show git status', diff: 'Show git diff', log: 'Show git history', add: 'Stage changes', commit: 'Commit changes',
  push: 'Push commits', pull: 'Pull changes', fetch: 'Fetch from remote', checkout: 'Switch git branch or restore files',
  switch: 'Switch git branch', branch: 'List or manage git branches', merge: 'Merge a branch', rebase: 'Rebase commits',
  stash: 'Stash changes', clone: 'Clone a repository', show: 'Show a git object', reset: 'Reset git state', restore: 'Restore files',
}
const SCRIPT_VERBS: Record<string, string> = {
  test: 'Run the tests', build: 'Build the project', dev: 'Start the dev server', start: 'Start the app', lint: 'Run the linter',
  install: 'Install dependencies', ci: 'Install dependencies from the lockfile', 'test:e2e': 'Run the end-to-end tests',
}

/** Splits a command into whitespace-separated words, honouring simple quotes. */
function words(s: string): string[] {
  return (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'))
}

function describeOne(segment: string): string {
  let w = words(segment.trim())
  while (w.length && /^[A-Z_][A-Z0-9_]*=/.test(w[0])) w = w.slice(1) // leading VAR=value
  if (w[0] === 'sudo') w = w.slice(1)
  const [cmd, ...args] = w
  if (!cmd) return ''
  const bin = cmd.split('/').pop()!
  if (bin === 'git') {
    const sub = args.find(isArg)
    return (sub && GIT[sub]) || `Run git ${sub ?? ''}`.trim()
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(bin)) {
    const rest = args.filter(isArg)
    const sub = rest[0] === 'run' ? rest[1] : rest[0]
    if (!sub) return `Run ${bin}`
    return SCRIPT_VERBS[sub] ?? (rest[0] === 'run' ? `Run the ${sub} script` : `Run ${bin} ${sub}`)
  }
  if (VERBS[bin]) return VERBS[bin](args)
  return `Run ${bin}`
}

export function describeCommand(command: string, description?: unknown): string {
  if (typeof description === 'string' && description.trim()) return description.trim()
  const parts = command.split(/\s*(?:&&|\|\||;|\n)\s*/).map(describeOne).filter(Boolean)
  if (!parts.length) return ''
  // Pipes read as one step ("Search for x in y" | head → just the first stage plus a note).
  return parts.join(', then ').replace(/^./, (c) => c.toUpperCase())
}
