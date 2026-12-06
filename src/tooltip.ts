/**
 * Replaces the browser's native `title` tooltips (unstylable, small, tight) with a styled bubble.
 * On hover the `title` is moved into `data-tip` so the native one never shows, and restored on leave.
 */
const SHOW_DELAY_MS = 400
const MARGIN = 8

export function installTooltips(): void {
  const bubble = document.createElement('div')
  bubble.className = 'tooltip'
  bubble.setAttribute('role', 'tooltip')
  bubble.setAttribute('aria-hidden', 'true') // an empty tooltip has no name; it is only exposed while it shows text
  document.body.appendChild(bubble)

  let current: HTMLElement | null = null
  let timer: number | undefined

  const hide = () => {
    window.clearTimeout(timer)
    bubble.classList.remove('visible')
    bubble.setAttribute('aria-hidden', 'true')
    if (current) {
      const tip = current.getAttribute('data-tip')
      if (tip !== null && !current.hasAttribute('title')) current.setAttribute('title', tip)
      current.removeAttribute('data-tip')
      current = null
    }
  }

  const place = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const b = bubble.getBoundingClientRect()
    let left = r.left + r.width / 2 - b.width / 2
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - b.width - MARGIN))
    let top = r.bottom + 6
    if (top + b.height > window.innerHeight - MARGIN) top = Math.max(MARGIN, r.top - b.height - 6)
    bubble.style.left = `${left}px`
    bubble.style.top = `${top}px`
  }

  const show = (el: HTMLElement | null, delay: number) => {
    if (el === current) return
    hide()
    if (!el) return
    const tip = el.getAttribute('title')
    if (!tip) return
    el.setAttribute('data-tip', tip)
    el.removeAttribute('title')
    current = el
    timer = window.setTimeout(() => {
      bubble.textContent = tip
      place(el)
      bubble.classList.add('visible')
      bubble.removeAttribute('aria-hidden')
    }, delay)
  }
  document.addEventListener('mouseover', (e) => show((e.target as Element | null)?.closest?.('[title], [data-tip]') as HTMLElement | null, SHOW_DELAY_MS))
  // Keyboard focus shows the tip too (only when the browser would draw a focus ring, so clicks don't pop one up).
  document.addEventListener('focusin', (e) => {
    const el = e.target as HTMLElement | null
    if (el?.matches?.(':focus-visible') && el.hasAttribute('title')) show(el, SHOW_DELAY_MS)
  })
  for (const ev of ['mousedown', 'scroll', 'blur']) window.addEventListener(ev, hide, true)
  document.addEventListener('mouseleave', hide)
  // Escape dismisses a tip (WCAG 1.4.13); other keys leave it, so it stays while you read it.
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide() }, true)
}
