import { ref, watch } from 'vue'

export type Theme = 'light' | 'dark'

const THEME_KEY = 'tuska.theme'

function load(): Theme {
  try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
}

/** The colour theme. Light is the default; changing it restyles the running app via `data-theme` on <html>. */
export const theme = ref<Theme>(load())

watch(theme, (t) => {
  document.documentElement.dataset.theme = t
  try { localStorage.setItem(THEME_KEY, t) } catch { /* storage unavailable: keep it for this session only */ }
}, { immediate: true })
