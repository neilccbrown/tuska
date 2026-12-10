import { ref, watch } from 'vue'
import { isHarnessId, type HarnessId } from '../../electron/agentEvents'
import { ENGAGE_INSTRUCTIONS, type EngageStarter } from './engage'
import { DEFAULT_REVIEW_PROMPT } from './taskTypes'

export type Theme = 'light' | 'dark' | 'vdu'

const THEME_KEY = 'tuska.theme'

function load(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    return saved === 'dark' || saved === 'vdu' ? saved : 'light'
  } catch { return 'light' }
}

/** The colour theme. Light is the default; changing it restyles the running app via `data-theme` on <html>. */
export const theme = ref<Theme>(load())

watch(theme, (t) => {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = t
  try { localStorage.setItem(THEME_KEY, t) } catch { /* storage unavailable: keep it for this session only */ }
}, { immediate: true })

// ---- Sound ----

const SOUND_KEY = 'tuska.soundOnFinish'

function loadSound(): boolean {
  try { return localStorage.getItem(SOUND_KEY) === 'true' } catch { return false }
}

/** Whether to play a short sound when the agent has stopped and is waiting for the user. Off by default. */
export const soundOnFinish = ref<boolean>(loadSound())

watch(soundOnFinish, (v) => {
  try { localStorage.setItem(SOUND_KEY, String(v)) } catch { /* keep for this session only */ }
})

let audio: AudioContext | undefined

/** Plays a short two-note chime, if the user has turned sound on. Never throws: no audio device just means silence. */
export function playFinishSound(): void {
  if (!soundOnFinish.value) return
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio ??= new Ctx()
    const ctx = audio
    void ctx.resume?.()
    const start = ctx.currentTime
    for (const [i, freq] of [660, 880].entries()) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const at = start + i * 0.15
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3)
      osc.connect(gain).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + 0.32)
    }
  } catch { /* no sound available */ }
}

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

// ---- Installing dependencies ----

const FAST_INSTALL_KEY = 'tuska.fastInstall'

function loadFastInstall(): boolean {
  try { return localStorage.getItem(FAST_INSTALL_KEY) !== 'false' } catch { return true }
}

/**
 * "Speed up npm installation": a new task copies the node_modules of another task of the same project that has an identical
 * install, rather than running `npm ci`. On by default; a project can override it.
 */
export const fastInstall = ref<boolean>(loadFastInstall())

watch(fastInstall, (v) => {
  try { localStorage.setItem(FAST_INSTALL_KEY, String(v)) } catch { /* keep for this session only */ }
})

/** Whether new tasks in a project copy an identical install instead of running one: its own setting if it has one, else the central one. */
export function fastInstallFor(project?: { fastInstall?: boolean }): boolean {
  return typeof project?.fastInstall === 'boolean' ? project.fastInstall : fastInstall.value
}

// ---- Engage prompts ----

const ENGAGE_KEY = 'tuska.engagePrompts'
/** The key for the standing instructions; the starters use their own ids. */
export const ENGAGE_INSTRUCTIONS_KEY = 'instructions'

function loadEngagePrompts(): Record<string, string> {
  try {
    const saved = JSON.parse(localStorage.getItem(ENGAGE_KEY) ?? '{}') ?? {}
    return Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'string')) as Record<string, string>
  } catch { return {} }
}

/** The user's own wording for the Engage pane's instructions and starters, by key. Blank or absent means the built-in text. */
export const engagePrompts = ref<Record<string, string>>(loadEngagePrompts())

watch(engagePrompts, (p) => {
  try { localStorage.setItem(ENGAGE_KEY, JSON.stringify(p)) } catch { /* keep for this session only */ }
}, { deep: true })

/** The standing instructions every Engage conversation runs under. */
export const engageInstructions = (): string => engagePrompts.value[ENGAGE_INSTRUCTIONS_KEY]?.trim() || ENGAGE_INSTRUCTIONS
/** What a starter sends as the first message. */
export const starterPrompt = (s: EngageStarter): string => engagePrompts.value[s.id]?.trim() || s.prompt

// ---- Prompts ----

export type PromptKey = 'upload' | 'instructions'
export type PromptTexts = Record<PromptKey, string>

export const DEFAULT_UPLOAD_PROMPT = 'Commit and push to main'
export const DEFAULT_PROMPTS: PromptTexts = { upload: DEFAULT_UPLOAD_PROMPT, instructions: '' }
const PROMPTS_KEY = 'tuska.prompts'

function loadPrompts(): PromptTexts {
  try {
    const saved = JSON.parse(localStorage.getItem(PROMPTS_KEY) ?? '{}') ?? {}
    return {
      upload: typeof saved.upload === 'string' ? saved.upload : DEFAULT_PROMPTS.upload,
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

/** The user's extra instructions for a project's agent runs: its own override if set (even blank), else the central ones. */
export function instructionsFor(project?: Overrides): string {
  return (project?.prompts?.instructions ?? prompts.value.instructions).trim()
}

// ---- Pull request review ----

const REVIEW_KEY = 'tuska.reviewPrompt'

function loadReviewPrompt(): string {
  try { const v = JSON.parse(localStorage.getItem(REVIEW_KEY) ?? '""'); return typeof v === 'string' ? v : '' } catch { return '' }
}

/** The user's own wording for the "review a pull request" prompt; blank means the built-in one. Wrapped in an object so it can be edited in place. */
export const reviewPrompt = ref<{ text: string }>({ text: loadReviewPrompt() })

watch(reviewPrompt, (v) => {
  try { localStorage.setItem(REVIEW_KEY, JSON.stringify(v.text)) } catch { /* keep for this session only */ }
}, { deep: true })

/** The instructions sent when reviewing a pull request: the user's wording, else the built-in one. */
export const reviewPromptText = (): string => reviewPrompt.value.text.trim() || DEFAULT_REVIEW_PROMPT

// ---- Verification ----

/** `text` is the user's own wording; blank means the built-in one. */
export interface VerificationSetting { enabled: boolean; text: string }
const VERIFICATION_KEY = 'tuska.verification'

function loadVerification(): VerificationSetting {
  try {
    const saved = JSON.parse(localStorage.getItem(VERIFICATION_KEY) ?? '{}') ?? {}
    return { enabled: saved.enabled !== false, text: typeof saved.text === 'string' ? saved.text : '' }
  } catch { return { enabled: true, text: '' } }
}

/** Whether the agent is asked to end substantial replies with a "## Verification" section, and optionally the user's own wording for that request (blank means the built-in one). */
export const verification = ref<VerificationSetting>(loadVerification())

watch(verification, (v) => {
  try { localStorage.setItem(VERIFICATION_KEY, JSON.stringify(v)) } catch { /* keep for this session only */ }
}, { deep: true })

/** What to send with a prompt: false to turn the Verification request off, the user's wording, or undefined for the built-in one. */
export function verificationFor(): string | false | undefined {
  if (!verification.value.enabled) return false
  return verification.value.text.trim() || undefined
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

/** What a fresh install starts with: Sonnet, or if that is not on offer the third most powerful model (the list is ordered most powerful first), at medium effort. */
export const INITIAL_AI: AiChoice = {
  model: (MODEL_CHOICES as readonly string[]).includes('sonnet') ? 'sonnet' : (MODEL_CHOICES[2] ?? MODEL_CHOICES[MODEL_CHOICES.length - 1] ?? ''),
  effort: 'medium',
}

function loadAi(): AiChoice {
  try {
    const raw = localStorage.getItem(AI_KEY)
    if (raw === null) return { ...INITIAL_AI }
    const saved = JSON.parse(raw) ?? {}
    return { model: validModel(saved.model), effort: validEffort(saved.effort) }
  } catch { return { ...INITIAL_AI } }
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
