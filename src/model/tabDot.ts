import { onBeforeUnmount, watch } from 'vue'
import { projects } from './store'
import { isBusy } from './taskState'

/** Whether the user can be taken to have seen the app: its tab is showing and its window has the keyboard. */
const looking = () => document.visibilityState === 'visible' && document.hasFocus()

/** The app's icon with a dot in its top right corner, as a data URL (the CSP allows those for images). */
function dottedIcon(): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const size = 64
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const g = canvas.getContext('2d')
      if (!g) return reject(new Error('no canvas'))
      g.drawImage(img, 0, 0, size, size)
      g.beginPath()
      g.arc(size - 17, 17, 15, 0, Math.PI * 2)
      g.fillStyle = '#11273d' // the blue at the bottom middle of the icon
      g.fill()
      g.lineWidth = 4
      g.strokeStyle = '#fff'
      g.stroke()
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => reject(new Error('no icon'))
    img.src = `${import.meta.env.BASE_URL}favicon.png`
  })
}

/**
 * Puts a dot on the browser tab's icon when a task finishes while the user is elsewhere, and takes it off once they come
 * back. Only a task seen working and then stopping counts, so one already dealt with never brings the dot back.
 */
export function useTabDot() {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')].map((el) => ({ el, href: el.getAttribute('href')! }))
  let wanted = false
  let icon: Promise<string> | undefined

  const clear = () => {
    wanted = false
    for (const { el, href } of links) el.setAttribute('href', href)
  }
  const show = () => {
    wanted = true
    icon ??= dottedIcon()
    icon.then((url) => { if (wanted) for (const { el } of links) el.setAttribute('href', url) })
      .catch(() => { icon = undefined }) // no dot this time; try again at the next finish
  }

  // A queued message keeps a task going, unless a failed run is holding the queue back.
  const working = () => projects.value.flatMap((p) => p.tasks.map((t) => [t.id, isBusy(t) || (!!t.queued?.length && t.status !== 'error')] as const))
  watch(working, (now, before) => {
    const was = new Map(before)
    if (!looking() && now.some(([id, busy]) => !busy && was.get(id))) show()
  })

  const onReturn = () => { if (looking()) clear() }
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  onBeforeUnmount(() => {
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
    clear()
  })
}
