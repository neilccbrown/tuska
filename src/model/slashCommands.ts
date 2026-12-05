import { ref } from 'vue'
import type { AgentCommands } from '../../electron/agentEvents'

/** One "/" command the prompt box can complete. */
export interface SlashCommand { name: string; description?: string }

/**
 * Built-in commands that do nothing useful when the prompt is sent to `claude -p` (no terminal UI, and Tuska owns the
 * session itself), so they are not offered. The CLI's own `terminal_slash_commands` and internal `__` names are hidden too.
 */
const HEADLESS_HIDDEN = new Set([
  'clear', 'fast', 'agents', 'insights', 'heapdump', 'recap', 'rename', 'team-onboarding', 'workflow-launch-exec',
  'remote-control', 'doctor', 'color', 'focus', 'reload-plugins', 'reload-skills', 'design-consent', 'design-revoke',
])

/** One-liners for built-ins, which the CLI lists by name only. */
const BUILTIN_DESCRIPTIONS: Record<string, string> = {
  model: 'Show or switch the model',
  compact: 'Summarise the conversation to free up context',
  context: 'Show how much of the context window is used',
  usage: 'Show plan usage and limits',
  effort: 'Set the reasoning effort',
  config: 'Show or change settings',
  mcp: 'Show MCP server status',
  init: 'Create a CLAUDE.md for this project',
  goal: 'Set a goal the agent keeps working towards',
  advisor: 'Choose an advisor model',
  autocompact: 'Show or change the auto-compact window',
  'output-style': 'Show or change the output style',
  'security-review': 'Review pending changes for security problems',
  ultrareview: 'Deep multi-agent review of the current branch',
  'extra-usage': 'Show or configure extra usage',
  'usage-credits': 'Show usage credits',
  'list-agents': 'List running agents',
  import: 'Import settings from another tool',
  'skill-doctor': 'Check skills for problems',
  'code-review': 'Review the current diff or a PR for bugs',
  simplify: 'Review changed code for reuse and simplification, then fix',
  loop: 'Run a prompt or command repeatedly on an interval',
  schedule: 'Create or manage scheduled cloud agents',
  'claude-api': 'Reference for building with the Claude API and SDKs',
  run: "Launch the project's app to see a change working",
  dataviz: 'Guidance for making charts and dashboards',
  'update-config': 'Change Claude Code settings, hooks and permissions',
  'fewer-permission-prompts': 'Add an allowlist to cut down permission prompts',
  'claude-approvals': 'Work with Claude Approvals policy files',
  'plugin-authoring': 'Make a mod: theme, panel, slash command or hook',
  debug: 'Help debug a problem',
  verify: 'Verify that a change works',
  batch: 'Run a change across many files in parallel',
  design: 'Design help',
  'design-sync': 'Sync a design',
  doctor: 'Check the health of the installation',
}

/** One short line: the first sentence, cut to fit a popup row. */
function shorten(text: string, max = 110): string {
  const first = text.split(/(?<=[.!?])\s/)[0]
  return first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`
}

/** Turns a `session` event's command names (and the descriptions the host read from skill files) into the commands to offer. */
export function commandsFromInit(ev: { commands?: AgentCommands } | null | undefined): SlashCommand[] {
  const c = ev?.commands
  const names = c?.names
  if (!c || !Array.isArray(names)) return []
  const hidden = new Set<string>(Array.isArray(c.hidden) ? c.hidden.filter((n: unknown) => typeof n === 'string') : [])
  const described: Record<string, unknown> = c.descriptions && typeof c.descriptions === 'object' ? c.descriptions : {}
  const out: SlashCommand[] = []
  for (const n of names) {
    if (typeof n !== 'string' || !n || n.startsWith('__') || hidden.has(n) || HEADLESS_HIDDEN.has(n)) continue
    // A plugin skill ("anthropic-skills:pdf") is described by the skill file of its short name.
    const d = described[n] ?? described[n.slice(n.lastIndexOf(':') + 1)]
    const text = typeof d === 'string' && d ? d : BUILTIN_DESCRIPTIONS[n]
    out.push({ name: n, description: text ? shorten(text) : undefined })
  }
  return out
}

/** The commands to complete for a prompt box: nothing unless the whole draft is a "/word" with no space yet. Prefix matches first. */
export function matchCommands(commands: SlashCommand[], draft: string, limit = 50): SlashCommand[] {
  const m = /^\/(\S*)$/.exec(draft)
  if (!m) return []
  const q = m[1].toLowerCase()
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(q))
  const rest = commands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q))
  return [...starts, ...rest].slice(0, limit)
}

/** What to offer before Claude has reported its own list (a new install, or a task that has not run yet): the built-ins that work headlessly. */
export const FALLBACK_COMMANDS: SlashCommand[] = Object.entries(BUILTIN_DESCRIPTIONS).map(([name, description]) => ({ name, description }))

const KEY = 'tuska.slashCommands'
function load(): SlashCommand[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    const saved = Array.isArray(v) ? v.filter((c) => c && typeof c.name === 'string') : []
    return saved.length ? saved : FALLBACK_COMMANDS
  } catch { return FALLBACK_COMMANDS }
}

/** The commands Claude last reported. Kept across restarts so even a task that has not run yet can complete them. */
export const slashCommands = ref<SlashCommand[]>(load())

/** Remembers the list from a `session` event. */
export function noteInit(ev: { commands?: AgentCommands }) {
  const cmds = commandsFromInit(ev)
  if (!cmds.length) return
  slashCommands.value = cmds
  try { localStorage.setItem(KEY, JSON.stringify(cmds)) } catch { /* keep for this session only */ }
}
