import { ref, watch } from 'vue'
import { isHarnessId, type HarnessId } from '../../electron/agentEvents'
import { HARNESS_IDS } from './harness'
import { MODEL_VALUE } from '../../electron/modelValue'
import { ENGAGE_INSTRUCTIONS, type EngageStarter } from './engage'
import { DEFAULT_REVIEW_PROMPT } from './taskTypes'
import { readBoolPref, readJsonPref, readPref, writeBoolPref, writeJsonPref, writePref } from './uiPrefs'

// Everything here is a central UI setting kept in localStorage through ./uiPrefs (see docs/architecture.md, "Two places for state").

/** A stored JSON object, or `{}` if there is none or it is anything else. Its fields still need checking. */
function readObjectPref(key: string): Record<string, unknown> {
  const v = readJsonPref(key)
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export type Theme = 'light' | 'dark' | 'vdu'

const THEME_KEY = 'tuska.theme'

function load(): Theme {
  const saved = readPref(THEME_KEY)
  return saved === 'dark' || saved === 'vdu' ? saved : 'light'
}

/** The colour theme. Light is the default; changing it restyles the running app via `data-theme` on <html>. */
export const theme = ref<Theme>(load())

watch(theme, (t) => {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = t
  writePref(THEME_KEY, t)
}, { immediate: true })

// ---- Sound ----

const SOUND_KEY = 'tuska.soundOnFinish'

/** Whether to play a short sound when the agent has stopped and is waiting for the user. Off by default. */
export const soundOnFinish = ref<boolean>(readBoolPref(SOUND_KEY, false))

watch(soundOnFinish, (v) => writeBoolPref(SOUND_KEY, v))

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

/** How often, in minutes, each project's shared history is fetched from its remote while the window is in use. 0 turns it off. */
export const autoFetchMinutes = ref<number>(validMinutes(readJsonPref(AUTO_FETCH_KEY)) ?? DEFAULT_AUTO_FETCH_MINUTES)

watch(autoFetchMinutes, (m) => writeJsonPref(AUTO_FETCH_KEY, m))

/** The auto-fetch interval for a project: its own setting if it has one, else the central one. 0 means never. */
export function autoFetchMinutesFor(project?: { autoFetchMinutes?: number }): number {
  return validMinutes(project?.autoFetchMinutes) ?? validMinutes(autoFetchMinutes.value) ?? DEFAULT_AUTO_FETCH_MINUTES
}

// ---- Installing dependencies ----

const FAST_INSTALL_KEY = 'tuska.fastInstall'

/**
 * "Speed up npm installation": a new task copies the node_modules of another task of the same project that has an identical
 * install, rather than running `npm ci`. On by default; a project can override it.
 */
export const fastInstall = ref<boolean>(readBoolPref(FAST_INSTALL_KEY, true))

watch(fastInstall, (v) => writeBoolPref(FAST_INSTALL_KEY, v))

/** Whether new tasks in a project copy an identical install instead of running one: its own setting if it has one, else the central one. */
export function fastInstallFor(project?: { fastInstall?: boolean }): boolean {
  return typeof project?.fastInstall === 'boolean' ? project.fastInstall : fastInstall.value
}

// ---- Engage prompts ----

const ENGAGE_KEY = 'tuska.engagePrompts'
/** The key for the standing instructions; the starters use their own ids. */
export const ENGAGE_INSTRUCTIONS_KEY = 'instructions'

function loadEngagePrompts(): Record<string, string> {
  return Object.fromEntries(Object.entries(readObjectPref(ENGAGE_KEY)).filter(([, v]) => typeof v === 'string')) as Record<string, string>
}

/** The user's own wording for the Engage pane's instructions and starters, by key. Blank or absent means the built-in text. */
export const engagePrompts = ref<Record<string, string>>(loadEngagePrompts())

watch(engagePrompts, (p) => writeJsonPref(ENGAGE_KEY, p), { deep: true })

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
  const saved = readObjectPref(PROMPTS_KEY)
  return {
    upload: typeof saved.upload === 'string' ? saved.upload : DEFAULT_PROMPTS.upload,
    instructions: typeof saved.instructions === 'string' ? saved.instructions : DEFAULT_PROMPTS.instructions,
  }
}

/** The central prompt texts, shared by every project unless a project overrides them. */
export const prompts = ref<PromptTexts>(loadPrompts())

watch(prompts, (p) => writeJsonPref(PROMPTS_KEY, p), { deep: true })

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
  const v = readJsonPref(REVIEW_KEY)
  return typeof v === 'string' ? v : ''
}

/** The user's own wording for the "review a pull request" prompt; blank means the built-in one. Wrapped in an object so it can be edited in place. */
export const reviewPrompt = ref<{ text: string }>({ text: loadReviewPrompt() })

watch(reviewPrompt, (v) => writeJsonPref(REVIEW_KEY, v.text), { deep: true })

/** The instructions sent when reviewing a pull request: the user's wording, else the built-in one. */
export const reviewPromptText = (): string => reviewPrompt.value.text.trim() || DEFAULT_REVIEW_PROMPT

// ---- Verification ----

/** `text` is the user's own wording; blank means the built-in one. */
export interface VerificationSetting { enabled: boolean; text: string }
const VERIFICATION_KEY = 'tuska.verification'

function loadVerification(): VerificationSetting {
  const saved = readObjectPref(VERIFICATION_KEY)
  return { enabled: saved.enabled !== false, text: typeof saved.text === 'string' ? saved.text : '' }
}

/** Whether the agent is asked to end substantial replies with a "## Verification" section, and optionally the user's own wording for that request (blank means the built-in one). */
export const verification = ref<VerificationSetting>(loadVerification())

watch(verification, (v) => writeJsonPref(VERIFICATION_KEY, v), { deep: true })

/** What to send with a prompt: false to turn the Verification request off, the user's wording, or undefined for the built-in one. */
export function verificationFor(): string | false | undefined {
  if (!verification.value.enabled) return false
  return verification.value.text.trim() || undefined
}

// ---- Coding agent ----

const HARNESS_KEY = 'tuska.harness'

function loadHarness(): HarnessId {
  const v = readPref(HARNESS_KEY)
  return isHarnessId(v) ? v : 'claude'
}

/** The coding agent new tasks use in every project that does not choose its own. */
export const defaultHarness = ref<HarnessId>(loadHarness())

watch(defaultHarness, (h) => writePref(HARNESS_KEY, h))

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
type OtherAgent = Exclude<HarnessId, 'claude'>
/** Claude's choice, with the other agents' alongside it (the shape that was saved when there was only Claude). */
export type AiSettings = AiChoice & Partial<Record<OtherAgent, AiChoice>>
export type AiOverrideSettings = Partial<AiChoice> & Partial<Record<OtherAgent, Partial<AiChoice>>>
type AiOverrides = { ai?: AiOverrideSettings }

const isOneOf = (list: readonly string[], v: unknown): v is string => typeof v === 'string' && list.includes(v)

// Other agents offer whatever their CLI says, so only the form of a value is checked. A Claude alias means nothing to them.
const validModel = (v: unknown, agent: HarnessId = 'claude'): string =>
  agent === 'claude' ? (isOneOf(MODEL_CHOICES, v) ? v : '')
  : typeof v === 'string' && MODEL_VALUE.test(v) && !isOneOf(MODEL_CHOICES, v) ? v : ''
const validEffort = (v: unknown, agent: HarnessId = 'claude'): string =>
  agent === 'claude' ? (isOneOf(EFFORT_CHOICES, v) ? v : '') : typeof v === 'string' && /^[a-z]{1,16}$/.test(v) ? v : ''

/** What a fresh install starts with: Sonnet, or if that is not on offer the third most powerful model (the list is ordered most powerful first), at medium effort. */
export const INITIAL_AI: AiChoice = {
  model: (MODEL_CHOICES as readonly string[]).includes('sonnet') ? 'sonnet' : (MODEL_CHOICES[2] ?? MODEL_CHOICES[MODEL_CHOICES.length - 1] ?? ''),
  effort: 'medium',
}

function loadAi(): AiSettings {
  const raw = readJsonPref(AI_KEY)
  if (!raw || typeof raw !== 'object') return { ...INITIAL_AI } // never saved, or damaged
  const saved = raw as Record<string, any>
  const out: AiSettings = { model: validModel(saved.model), effort: validEffort(saved.effort) }
  for (const h of HARNESS_IDS) {
    if (h !== 'claude' && saved[h] && typeof saved[h] === 'object') out[h] = { model: validModel(saved[h].model, h), effort: validEffort(saved[h].effort, h) }
  }
  return out
}

/** The model and effort new tasks start with, per coding agent, for every project that does not override them ('' = the agent's own default). */
export const aiDefaults = ref<AiSettings>(loadAi())

watch(aiDefaults, (c) => writeJsonPref(AI_KEY, c), { deep: true })

export function defaultAiFor(agent: HarnessId): AiChoice {
  const c = agent === 'claude' ? aiDefaults.value : aiDefaults.value[agent as OtherAgent]
  return { model: c?.model ?? '', effort: c?.effort ?? '' }
}

export function setDefaultAi(agent: HarnessId, key: keyof AiChoice, v: string): void {
  if (agent === 'claude') aiDefaults.value[key] = v
  else aiDefaults.value[agent as OtherAgent] = { ...defaultAiFor(agent), [key]: v }
}

/** What a project overrides for an agent; a field that is absent follows the central default. */
export function aiOverrideFor(project: AiOverrides | undefined, agent: HarnessId): Partial<AiChoice> {
  return (agent === 'claude' ? project?.ai : project?.ai?.[agent as OtherAgent]) ?? {}
}

/** Sets a project's override of one field, or with `undefined` removes it. */
export function setAiOverride(project: AiOverrides, agent: HarnessId, key: keyof AiChoice, v: string | undefined): void {
  const ai: AiOverrideSettings = { ...project.ai }
  const choice: Partial<AiChoice> = agent === 'claude' ? ai : { ...ai[agent as OtherAgent] }
  if (v === undefined) delete choice[key]
  else choice[key] = v
  if (agent !== 'claude') {
    if (Object.keys(choice).length) ai[agent as OtherAgent] = choice
    else delete ai[agent as OtherAgent]
  }
  project.ai = Object.keys(ai).length ? ai : undefined
}

/** The model and effort an agent's tasks use unless given their own: the project's override if set, else the central default. */
export function aiFor(project?: AiOverrides, agent: HarnessId = 'claude'): AiChoice {
  const own = aiOverrideFor(project, agent)
  const central = defaultAiFor(agent)
  return {
    model: own.model !== undefined ? validModel(own.model, agent) : central.model,
    effort: own.effort !== undefined ? validEffort(own.effort, agent) : central.effort,
  }
}

/** What a task runs with: its own choice from the header dropdowns, else `aiFor`. */
export function aiForTask(task: { harness?: HarnessId; model?: string; effort?: string }, project?: AiOverrides): AiChoice {
  const agent = task.harness ?? 'claude'
  const base = aiFor(project, agent)
  return {
    model: task.model === undefined ? base.model : agent === 'claude' ? task.model : validModel(task.model, agent),
    effort: task.effort === undefined ? base.effort : agent === 'claude' ? task.effort : validEffort(task.effort, agent),
  }
}

/** The model Claude itself picked the last time a run was started without choosing one; what "Default" currently means. '' until one has run. */
export const claudeDefaultModel = ref(readPref(CLAUDE_DEFAULT_KEY) ?? '')

watch(claudeDefaultModel, (m) => writePref(CLAUDE_DEFAULT_KEY, m))

const CLAUDE_DEFAULT_EFFORT_KEY = 'tuska.claudeDefaultEffort'

/** The effort Claude ran at the last time a run was started without choosing one (from the user's Claude settings); what effort "Default" currently means. */
export const claudeDefaultEffort = ref(validEffort(readPref(CLAUDE_DEFAULT_EFFORT_KEY)))

watch(claudeDefaultEffort, (e) => writePref(CLAUDE_DEFAULT_EFFORT_KEY, e))

/** The label for a "Default" choice in an effort list, saying which level that is when it is known (only Claude tells us). */
export function defaultEffortLabel(agent: HarnessId = 'claude'): string {
  return agent === 'claude' && claudeDefaultEffort.value ? `Default (${claudeDefaultEffort.value})` : 'Default'
}

/** The label for a "Default" choice in a model list, saying which model that is when it is known. */
export function defaultModelLabel(agent: HarnessId = 'claude'): string {
  return agent === 'claude' && claudeDefaultModel.value ? `Default (${claudeDefaultModel.value})` : 'Default'
}

// ---- Tools ----

/** The command that opens a terminal; blank means the system's standard terminal. `{path}` stands for the folder. */
export interface ToolSettings { terminalCommand: string }
const TOOLS_KEY = 'tuska.tools'

function loadTools(): ToolSettings {
  const saved = readObjectPref(TOOLS_KEY)
  return { terminalCommand: typeof saved.terminalCommand === 'string' ? saved.terminalCommand : '' }
}

/** The central tool settings, shared by every project unless a project overrides them. */
export const tools = ref<ToolSettings>(loadTools())

watch(tools, (v) => writeJsonPref(TOOLS_KEY, v), { deep: true })

/** The terminal command for a project: its own override if set (even blank), else the central one. Blank means the system terminal. */
export function terminalCommandFor(project?: { tools?: { terminalCommand?: string } }): string {
  return (project?.tools?.terminalCommand ?? tools.value.terminalCommand).trim()
}
