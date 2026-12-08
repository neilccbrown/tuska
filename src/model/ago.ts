import { locale } from '../i18n'

/** How long ago an ISO timestamp was: "5m ago" in English, in the current language otherwise; a date after a month. */
export function ago(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = Math.max(0, Math.floor((Date.now() - ms) / 60000))
  const rtf = new Intl.RelativeTimeFormat(locale.value, { style: 'narrow' })
  if (d < 60) return rtf.format(-d, 'minute')
  if (d < 1440) return rtf.format(-Math.floor(d / 60), 'hour')
  if (d < 43200) return rtf.format(-Math.floor(d / 1440), 'day')
  return new Date(ms).toLocaleDateString(locale.value)
}
