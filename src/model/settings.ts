import { ref, watch } from 'vue'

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

// ---- Prompts ----

export type PromptKey = 'upload' | 'explain' | 'instructions'
export type PromptTexts = Record<PromptKey, string>

export const DEFAULT_UPLOAD_PROMPT = 'Commit and push to main'
/**
 * The built-in instructions for the Explain button. The saved setting is blank by default, meaning "use this", so
 * improving this text reaches everyone who has not written their own.
 */
export const DEFAULT_EXPLAIN_PROMPT = `You are explaining a code change to a reviewer who has not seen it. Work out what a pull request filed right now would contain: the commits on this branch that are not on the base branch, plus any uncommitted or untracked changes. Read the real diff before you write anything.

Write a short explanation in plain Markdown, in two parts.

1. **What and why** (2-5 sentences): describe the change at the level of behaviour and design, as you would to a colleague. Say what it adds, fixes or changes and how the pieces connect, for example "This adds a new field to the database to hold the configuration setting, and wires it through from the config dialog where the value can be set". Do not just list files here.

2. **Details**: a few concrete bullets with the lower-level facts: how many files changed (and how many lines added and removed), which areas or modules of the code they sit in and what changed in each, any new files, deleted files, dependencies or configuration, and whether tests were added or changed. Say which parts are committed and which are not yet committed.

Mention anything a reviewer should look at closely (risky changes, missing tests, leftover debugging, unrelated changes mixed in). Be accurate and concise, and do not invent anything you did not see in the diff.`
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
