import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Reads `description:` from a Markdown file's YAML frontmatter (simple one-line or folded values only). */
export function readDescription(file: string): string | undefined {
  let text: string
  try { text = fs.readFileSync(file, 'utf8').slice(0, 8000) } catch { return undefined }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!fm) return undefined
  const lines = fm[1].split(/\r?\n/)
  const i = lines.findIndex((l) => /^description\s*:/.test(l))
  if (i < 0) return undefined
  let value = lines[i].replace(/^description\s*:\s*/, '')
  if (/^[>|][+-]?$/.test(value.trim())) value = ''
  // Continuation lines (a folded or block scalar, or a wrapped plain one) are indented.
  for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) value += ` ${lines[j].trim()}`
  value = value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\s+/g, ' ')
  return value || undefined
}

/** The effort level the user's own Claude settings choose (`effortLevel`), i.e. what runs without `--effort`; undefined if none or unknown. */
export function readDefaultEffort(configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')): string | undefined {
  try {
    const level = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'))?.effortLevel
    return ['low', 'medium', 'high', 'xhigh', 'max'].includes(level) ? level : undefined
  } catch { return undefined }
}

/**
 * Descriptions for the user's and the project's own skills and custom commands, by command name. The CLI lists
 * commands by name only. Plugin skills are matched by their short name, so `anthropic-skills:pdf` finds a `pdf` skill.
 */
export function readCommandDescriptions(cwd: string, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')): Record<string, string> {
  const out: Record<string, string> = {}
  // Project entries come last so they win over the user's, as they do in Claude.
  for (const base of [configDir, path.join(cwd, '.claude')]) {
    const skills = path.join(base, 'skills')
    for (const dir of safeDirs(skills)) {
      const d = readDescription(path.join(skills, dir, 'SKILL.md'))
      if (d) { out[dir] = d; continue }
      // Synced skills sit one folder deeper (skills/synced/<id>/<name>/SKILL.md).
      for (const sub of safeDirs(path.join(skills, dir))) {
        for (const leaf of safeDirs(path.join(skills, dir, sub))) {
          const dd = readDescription(path.join(skills, dir, sub, leaf, 'SKILL.md'))
          if (dd) out[leaf] = dd
        }
      }
    }
    for (const file of safeFiles(path.join(base, 'commands'))) {
      const d = readDescription(path.join(base, 'commands', file))
      if (d) out[file.replace(/\.md$/, '')] = d
    }
  }
  return out
}

const safeDirs = (p: string) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name) } catch { return [] } }
const safeFiles = (p: string) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name) } catch { return [] } }
