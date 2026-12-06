/**
 * The app's global keyboard shortcuts. All use Cmd (macOS) or Ctrl (elsewhere) plus Shift, which keeps clear of the keys
 * browsers reserve (new window, new tab...). Keys are matched by physical `code`, since Shift changes what `key` says.
 */
export type ShortcutId = 'focusChat' | 'newTask' | 'prevTask' | 'nextTask' | 'files' | 'engage' | 'settings' | 'interrupt' | 'allow' | 'deny' | 'help'

export interface Shortcut { id: ShortcutId; code: string; /** What to show for the key itself. */ key: string }

export const SHORTCUTS: Shortcut[] = [
  { id: 'focusChat', code: 'KeyL', key: 'L' },
  { id: 'newTask', code: 'KeyK', key: 'K' },
  { id: 'prevTask', code: 'ArrowUp', key: '↑' },
  { id: 'nextTask', code: 'ArrowDown', key: '↓' },
  { id: 'files', code: 'KeyF', key: 'F' },
  { id: 'engage', code: 'KeyE', key: 'E' },
  { id: 'settings', code: 'Comma', key: ',' },
  { id: 'interrupt', code: 'Period', key: '.' },
  { id: 'allow', code: 'Enter', key: 'Enter' },
  { id: 'deny', code: 'Backspace', key: 'Backspace' },
  { id: 'help', code: 'Slash', key: '/' },
]

export interface KeyLike { code: string; key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }

export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** The shortcut a key press is, or undefined. A bare "?" (outside text fields) is also Help; the caller decides where that applies. */
export function matchShortcut(e: KeyLike, mac = isMac()): ShortcutId | undefined {
  if (e.altKey || !e.shiftKey) return undefined
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return undefined
  return SHORTCUTS.find((s) => s.code === e.code)?.id
}

export const isBareHelp = (e: KeyLike) => e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey

/** How to show a shortcut: "⌘⇧L" on macOS, "Ctrl+Shift+L" elsewhere. */
export function shortcutLabel(s: Shortcut, mac = isMac()): string {
  return mac ? `⌘⇧${s.key === 'Enter' ? '↩' : s.key === 'Backspace' ? '⌫' : s.key}` : `Ctrl+Shift+${s.key}`
}

/** Two Escape presses this close together (milliseconds) count as a double press. */
export const DOUBLE_ESC_MS = 500
