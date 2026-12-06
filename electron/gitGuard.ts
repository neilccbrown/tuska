/**
 * Refuses git commands that destroy work which cannot be recovered. Nothing in the app needs them except where a caller
 * opts in explicitly (see `gitDestructive`), so a bug or a hostile argument cannot reach them by accident.
 */

const FORCE_PUSH = /^(--force(-with-lease|-if-includes)?(=.*)?|--delete|--mirror|--prune|-[a-zA-Z]*[fd][a-zA-Z]*|\+.*)$/

/** Returns why `args` is dangerous, or undefined if it is fine. */
export function gitDanger(args: readonly string[]): string | undefined {
  // Skip global options (`-c k=v`, `-C dir`, `--git-dir=...`) to find the subcommand.
  let i = 0
  while (i < args.length && args[i].startsWith('-')) i += args[i] === '-c' || args[i] === '-C' ? 2 : 1
  const sub = args[i]
  const rest = args.slice(i + 1)
  const has = (...flags: string[]) => rest.some((a) => flags.includes(a))
  switch (sub) {
    case 'reset': return has('--hard', '--merge', '--keep') ? 'git reset --hard discards uncommitted work' : undefined
    case 'clean': return has('-n', '--dry-run') ? undefined : 'git clean deletes untracked files'
    case 'restore': return 'git restore overwrites files'
    case 'checkout': return has('--', '-f', '--force', '-B', '--ours', '--theirs') || rest.some((a) => /^-[a-zA-Z]*f/.test(a)) ? 'git checkout can overwrite local changes' : undefined
    case 'switch': return has('-f', '--force', '--discard-changes', '-C', '--force-create') ? 'git switch can discard local changes' : undefined
    case 'branch': return rest.some((a) => /^-[a-zA-Z]*[dDmM]$|^--(delete|force|move)$/.test(a)) ? 'git branch would delete or move a branch' : undefined
    case 'tag': return has('-d', '--delete', '-f', '--force') ? 'git tag would delete or move a tag' : undefined
    case 'push': return rest.some((a) => FORCE_PUSH.test(a)) ? 'git push would rewrite or delete remote history' : undefined
    case 'stash': return rest[0] === 'drop' || rest[0] === 'clear' ? 'git stash drop/clear loses stashed work' : undefined
    case 'gc': return rest.some((a) => /^--prune=(now|all)$/.test(a)) ? 'git gc --prune=now deletes unreferenced objects' : undefined
    case 'prune': case 'filter-branch': case 'filter-repo': case 'replace': return `git ${sub} rewrites or deletes history`
    case 'reflog': return rest[0] === 'expire' || rest[0] === 'delete' ? 'git reflog expire/delete loses the way back' : undefined
    case 'update-ref': return has('-d') ? 'git update-ref -d deletes a ref' : undefined
    case 'worktree': return rest[0] === 'remove' || rest[0] === 'prune' ? 'git worktree remove deletes a working copy' : undefined
    case 'rm': return 'git rm deletes files'
    default: return undefined
  }
}

/** Throws if `args` is a destructive git command. */
export function assertGitSafe(args: readonly string[]): void {
  const why = gitDanger(args)
  if (why) throw new Error(`Refusing to run a destructive git command (${why}): git ${args.join(' ')}`)
}
