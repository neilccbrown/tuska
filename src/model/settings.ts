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
