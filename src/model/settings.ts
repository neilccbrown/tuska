import { ref, watch } from 'vue'
import { isHarnessId, type HarnessId } from '../../electron/agentEvents'

export type Theme = 'light' | 'dark'

const THEME_KEY = 'tuska.theme'

function load(): Theme {
  try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
}

/** The colour theme. Light is the default; changing it restyles the running app via `data-theme` on <html>. */
export const theme = ref<Theme>(load())

watch(theme, (t) => {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = t
  try { localStorage.setItem(THEME_KEY, t) } catch { /* storage unavailable: keep it for this session only */ }
}, { immediate: true })

// ---- Git ----

export const DEFAULT_GIT_TARGET = 'upstream/main'

/** The branch a project's +N/-X figures are measured against: its own setting, else the default. If a checkout lacks it, origin's default branch is used. */
export function gitTargetFor(project?: { gitTarget?: string }): string {
  return project?.gitTarget?.trim() || DEFAULT_GIT_TARGET
}

const AUTO_FETCH_KEY = 'tuska.autoFetchMinutes'
export const DEFAULT_AUTO_FETCH_MINUTES = 10

/** A whole number of minutes, 0 or more (0 = never fetch automatically); anything else is not a valid setting. */
export function validMinutes(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 525600 ? v : undefined
}

function loadAutoFetch(): number {
  try { return validMinutes(JSON.parse(localStorage.getItem(AUTO_FETCH_KEY) ?? 'null')) ?? DEFAULT_AUTO_FETCH_MINUTES } catch { return DEFAULT_AUTO_FETCH_MINUTES }
}

/** How often, in minutes, each project's shared history is fetched from its remote while the window is in use. 0 turns it off. */
export const autoFetchMinutes = ref<number>(loadAutoFetch())

watch(autoFetchMinutes, (m) => {
  try { localStorage.setItem(AUTO_FETCH_KEY, JSON.stringify(m)) } catch { /* keep for this session only */ }
})

/** The auto-fetch interval for a project: its own setting if it has one, else the central one. 0 means never. */
export function autoFetchMinutesFor(project?: { autoFetchMinutes?: number }): number {
  return validMinutes(project?.autoFetchMinutes) ?? validMinutes(autoFetchMinutes.value) ?? DEFAULT_AUTO_FETCH_MINUTES
}

// ---- Prompts ----

export type PromptKey = 'upload' | 'explain' | 'instructions'
export type PromptTexts = Record<PromptKey, string>

export const DEFAULT_UPLOAD_PROMPT = 'Commit and push to main'
/**
 * The built-in instructions for the Explain button. The saved setting is blank by default, meaning "use this", so
 * improving this text reaches everyone who has not written their own.
 */
export const DEFAULT_EXPLAIN_PROMPT = `Explain, for a busy reviewer, what a pull request filed right now would contain: the commits on this branch that are not on the base branch, plus any uncommitted or untracked changes. Read the real diff first.

Be brief: the whole answer should fit in about 8 lines. Write plain Markdown in exactly this shape.

- First, 2-3 sentences on the change at a high level: what it does and why, in terms of behaviour and design (for example "Adds a configurable Explain button that summarises the pending change, wired through the settings dialog"). Do not describe individual functions, commands or implementation steps.
- Then one line of numbers, like "6 files, +120 -35", saying so if some of it is not yet committed.
- Then a short bullet list of the directories that were modified (for example \`src/components\`, \`electron\`, \`tests/e2e\`), each with at most a few words on what changed there.

Mention a risk or oddity (missing tests, unrelated changes mixed in, leftover debugging) only if there is one, in a single line. Use inline code formatting for names of directories, files and identifiers. Do not invent anything you did not see in the diff.`
export const DEFAULT_PROMPTS: PromptTexts = { upload: DEFAULT_UPLOAD_PROMPT, explain: '', instructions: '' }
const PROMPTS_KEY = 'tuska.prompts'

function loadPrompts(): PromptTexts {
  try {
    const saved = JSON.parse(localStorage.getItem(PROMPTS_KEY) ?? '{}') ?? {}
    return {
      upload: typeof saved.upload === 'string' ? saved.upload : DEFAULT_PROMPTS.upload,
      explain: typeof saved.explain === 'string' ? saved.explain : DEFAULT_PROMPTS.explain,
      instructions: typeof saved.instructions === 'string' ? saved.instructions : DEFAULT_PROMPTS.instructions,
    }
  } catch { return { ...DEFAULT_PROMPTS } }
}

/** The central prompt texts, shared by every project unless a project overrides them. */
export const prompts = ref<PromptTexts>(loadPrompts())

watch(prompts, (p) => {
  try { localStorage.setItem(PROMPTS_KEY, JSON.stringify(p)) } catch { /* keep for this session only */ }
}, { deep: true })

type Overrides = { prompts?: Partial<PromptTexts> }

/** The text the Upload button sends for a project: its own override if set, else the central one. */
export function uploadPromptFor(project?: Overrides): string {
  return (project?.prompts?.upload ?? prompts.value.upload).trim() || DEFAULT_UPLOAD_PROMPT
}

/** The instructions the Explain button gives its separate agent session: the project's own override if set, else the central one, else the built-in default. */
export function explainPromptFor(project?: Overrides): string {
  return (project?.prompts?.explain ?? prompts.value.explain).trim() || DEFAULT_EXPLAIN_PROMPT
}

/** The user's extra instructions for a project's agent runs: its own override if set (even blank), else the central ones. */
export function instructionsFor(project?: Overrides): string {
  return (project?.prompts?.instructions ?? prompts.value.instructions).trim()
}

// ---- Coding agent ----

const HARNESS_KEY = 'tuska.harness'

function loadHarness(): HarnessId {
  try { const v = localStorage.getItem(HARNESS_KEY); return isHarnessId(v) ? v : 'claude' } catch { return 'claude' }
}

/** The coding agent new tasks use in every project that does not choose its own. */
export const defaultHarness = ref<HarnessId>(loadHarness())

watch(defaultHarness, (h) => {
  try { localStorage.setItem(HARNESS_KEY, h) } catch { /* keep for this session only */ }
})

/** The coding agent new tasks in a project use: the project's own choice if it has one, else the central default. */
export function harnessFor(project?: { harness?: HarnessId }): HarnessId {
  return isHarnessId(project?.harness) ? project.harness : defaultHarness.value
}

// ---- Model and effort ----

/** Model aliases the Claude CLI accepts for --model. An empty choice means "Claude's own default". */
export const MODEL_CHOICES = ['fable', 'opus', 'sonnet', 'haiku'] as const
/** Effort levels the Claude CLI accepts for --effort. */
export const EFFORT_CHOICES = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const AI_KEY = 'tuska.ai'
const CLAUDE_DEFAULT_KEY = 'tuska.claudeDefaultModel'

export interface AiChoice { model: string; effort: string }
type AiOverrides = { ai?: Partial<AiChoice>; }

const validModel = (v: unknown): string => (typeof v === 'string' && (MODEL_CHOICES as readonly string[]).includes(v) ? v : '')
const validEffort = (v: unknown): string => (typeof v === 'string' && (EFFORT_CHOICES as readonly string[]).includes(v) ? v : '')

function loadAi(): AiChoice {
  try {
    const saved = JSON.parse(localStorage.getItem(AI_KEY) ?? '{}') ?? {}
    return { model: validModel(saved.model), effort: validEffort(saved.effort) }
  } catch { return { model: '', effort: '' } }
}

/** The model and effort new tasks start with, for every project that does not override them ('' = Claude's own default). */
export const aiDefaults = ref<AiChoice>(loadAi())

watch(aiDefaults, (c) => {
  try { localStorage.setItem(AI_KEY, JSON.stringify(c)) } catch { /* keep for this session only */ }
}, { deep: true })

/** The model and effort a task uses unless it was given its own: the project's override if set, else the central default. */
export function aiFor(project?: AiOverrides): AiChoice {
  return {
    model: project?.ai?.model !== undefined ? validModel(project.ai.model) : aiDefaults.value.model,
    effort: project?.ai?.effort !== undefined ? validEffort(project.ai.effort) : aiDefaults.value.effort,
  }
}

function loadClaudeDefault(): string {
  try { return localStorage.getItem(CLAUDE_DEFAULT_KEY) ?? '' } catch { return '' }
}

/** The model Claude itself picked the last time a run was started without choosing one; what "Default" currently means. '' until one has run. */
export const claudeDefaultModel = ref(loadClaudeDefault())

watch(claudeDefaultModel, (m) => {
  try { localStorage.setItem(CLAUDE_DEFAULT_KEY, m) } catch { /* keep for this session only */ }
})

const CLAUDE_DEFAULT_EFFORT_KEY = 'tuska.claudeDefaultEffort'
function loadClaudeDefaultEffort(): string {
  try { return validEffort(localStorage.getItem(CLAUDE_DEFAULT_EFFORT_KEY)) } catch { return '' }
}

/** The effort Claude ran at the last time a run was started without choosing one (from the user's Claude settings); what effort "Default" currently means. */
export const claudeDefaultEffort = ref(loadClaudeDefaultEffort())

watch(claudeDefaultEffort, (e) => {
  try { localStorage.setItem(CLAUDE_DEFAULT_EFFORT_KEY, e) } catch { /* keep for this session only */ }
})

/** The label for a "Default" choice in an effort list, saying which level that is when it is known. */
export function defaultEffortLabel(): string {
  return claudeDefaultEffort.value ? `Default (${claudeDefaultEffort.value})` : 'Default'
}

/** The label for a "Default" choice in a model list, saying which model that is when it is known. */
export function defaultModelLabel(): string {
  return claudeDefaultModel.value ? `Default (${claudeDefaultModel.value})` : 'Default'
}

// ---- Tools ----

/** The command that opens a terminal; blank means the system's standard terminal. `{path}` stands for the folder. */
export interface ToolSettings { terminalCommand: string }
const TOOLS_KEY = 'tuska.tools'

function loadTools(): ToolSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(TOOLS_KEY) ?? '{}') ?? {}
    return { terminalCommand: typeof saved.terminalCommand === 'string' ? saved.terminalCommand : '' }
  } catch { return { terminalCommand: '' } }
}

/** The central tool settings, shared by every project unless a project overrides them. */
export const tools = ref<ToolSettings>(loadTools())

watch(tools, (v) => {
  try { localStorage.setItem(TOOLS_KEY, JSON.stringify(v)) } catch { /* keep for this session only */ }
}, { deep: true })

/** The terminal command for a project: its own override if set (even blank), else the central one. Blank means the system terminal. */
export function terminalCommandFor(project?: { tools?: { terminalCommand?: string } }): string {
  return (project?.tools?.terminalCommand ?? tools.value.terminalCommand).trim()
}
