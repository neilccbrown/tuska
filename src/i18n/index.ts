import { ref, watch } from 'vue'
import { en, type MessageKey, type Messages } from './en'
import { de } from './de'
import { fr } from './fr'

export type { MessageKey }

/**
 * To add a language: create `src/i18n/<code>.ts` exporting a (possibly partial) `Messages`, then list it here.
 * `name` is the language's own name, shown in the picker whatever the current language is.
 */
export const LOCALES: { code: string; name: string; messages: Messages }[] = [
  { code: 'en', name: 'English', messages: en },
  { code: 'fr', name: 'Français', messages: fr },
  { code: 'de', name: 'Deutsch', messages: de },
]

export const DEFAULT_LOCALE = 'en'
const LOCALE_KEY = 'tuska.locale'

const known = (code: unknown): code is string => typeof code === 'string' && LOCALES.some((l) => l.code === code)

/** The language to start in: the saved choice, else the browser's language if we have it, else English. */
export function detectLocale(saved: string | null | undefined, preferred: readonly string[] = []): string {
  if (known(saved)) return saved
  for (const p of preferred) {
    const base = p.toLowerCase().split('-')[0]
    if (known(base)) return base
  }
  return DEFAULT_LOCALE
}

function initial(): string {
  let saved: string | null = null
  try { saved = localStorage.getItem(LOCALE_KEY) } catch { /* storage unavailable */ }
  return detectLocale(saved, typeof navigator !== 'undefined' ? navigator.languages ?? [] : [])
}

/** The current language code. Changing it re-renders every translated string live. */
export const locale = ref<string>(initial())

watch(locale, (code) => {
  if (typeof document !== 'undefined') document.documentElement.lang = code
  try { localStorage.setItem(LOCALE_KEY, code) } catch { /* keep for this session only */ }
}, { immediate: true })

/** Looks `key` up in `code`'s catalogue, then English, then falls back to the key itself; fills `{name}` placeholders. */
export function translate(code: string, key: MessageKey, params?: Record<string, string | number>): string {
  const messages = LOCALES.find((l) => l.code === code)?.messages
  const text = messages?.[key] ?? en[key] ?? key
  return params ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m)) : text
}

/** Translate into the current language. Reads `locale`, so use it in templates or computed values to stay reactive. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(locale.value, key, params)
}
