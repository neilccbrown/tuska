import fs from 'node:fs'
import { git, planetPath } from './planet'

/**
 * Whether a GitHub workflow cancels a run in progress when a newer run of its concurrency group starts, read from the
 * workflow file itself: true / false when the file says so plainly, undefined when it cannot be told (job-level
 * concurrency, an expression, an unusual layout), so callers can fall back to guessing from the run history.
 */
export function cancelsInProgress(yaml: string): boolean | undefined {
  const lines = yaml.split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, '').replace(/\s+$/, ''))
  if (lines.some((l) => /^\s+concurrency\s*:/.test(l))) return undefined // per-job concurrency: not read
  const at = lines.findIndex((l) => /^concurrency\s*:/.test(l))
  if (at < 0) return false // no concurrency group: runs never cancel each other
  const inline = lines[at].replace(/^concurrency\s*:\s*/, '')
  if (inline && !inline.startsWith('{')) return false // `concurrency: some-group` is shorthand for a group without cancelling
  const block = inline ? [inline] : []
  for (const l of lines.slice(at + 1)) {
    if (l && !/^\s/.test(l)) break
    block.push(l)
  }
  const m = /cancel-in-progress\s*:\s*(.*)$/m.exec(block.join('\n'))
  if (!m) return false
  let v = m[1].trim()
  if (inline.startsWith('{')) v = v.replace(/\s*\}\s*$/, '').replace(/,.*$/, '').trim() // flow style: `{ group: x, cancel-in-progress: true }`
  v = v.replace(/^['"]|['"]$/g, '')
  return v === 'true' ? true : v === 'false' ? false : undefined // an expression is not evaluated
}

let checkoutsRoot: string | undefined
/** Where the project checkouts live, so a workflow file can be read from a project's planet. Set once at startup. */
export function setWorkflowCheckoutsRoot(root: string) { checkoutsRoot = root }

/** The text of `file` as of commit `sha` in the project's local planet, or undefined if the planet lacks the commit or the file. */
export async function readWorkflowAt(ciUrl: string, sha: string, file: string): Promise<string | undefined> {
  if (!checkoutsRoot || !/^[0-9a-f]{7,64}$/i.test(sha) || !/^\.github\/workflows\/[\w. -]+\.ya?ml$/.test(file)) return undefined
  const dir = planetPath(checkoutsRoot, ciUrl)
  if (!fs.existsSync(dir)) return undefined
  try { return await git(dir, ['show', `${sha}:${file}`], 10000) } catch { return undefined }
}
