<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

export interface MenuItem {
  label: string
  disabled?: boolean
  /** Explains why an item is disabled. */
  title?: string
  onSelect: () => void
}

const props = defineProps<{ items: MenuItem[]; x: number; y: number; label?: string }>()
const emit = defineEmits<{ close: [] }>()

const menu = ref<HTMLElement>()
const pos = ref({ x: props.x, y: props.y })

function onOutside(e: Event) {
  if (!menu.value?.contains(e.target as Node)) emit('close')
}
// Where focus was before the menu opened, so closing it puts the keyboard user back where they were.
const opener = document.activeElement as HTMLElement | null
function enabledItems(): HTMLElement[] {
  return [...(menu.value?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); emit('close'); return }
  if (e.key === 'Tab') { emit('close'); return } // as in native menus, Tab leaves the menu
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const items = enabledItems()
  if (!items.length) return
  e.preventDefault()
  const i = items.indexOf(document.activeElement as HTMLElement)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1)
  items[next]?.focus()
}

onMounted(async () => {
  window.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('keydown', onKey)
  window.addEventListener('blur', () => emit('close'))
  window.addEventListener('resize', () => emit('close'))
  await nextTick()
  // Keep the menu inside the window.
  const r = menu.value?.getBoundingClientRect()
  if (r) pos.value = { x: Math.max(0, Math.min(props.x, innerWidth - r.width - 4)), y: Math.max(0, Math.min(props.y, innerHeight - r.height - 4)) }
  menu.value?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onOutside, true)
  window.removeEventListener('keydown', onKey)
  const a = document.activeElement
  if (opener?.isConnected && (!a || a === document.body || menu.value?.contains(a))) opener.focus()
})

function choose(item: MenuItem) {
  if (item.disabled) return
  emit('close')
  item.onSelect()
}
</script>

<template>
  <Teleport to="body">
    <ul ref="menu" class="ctx" role="menu" :aria-label="label" :style="{ left: pos.x + 'px', top: pos.y + 'px' }" @contextmenu.prevent>
      <li v-for="item in items" :key="item.label" role="none">
        <button role="menuitem" :disabled="item.disabled" :aria-disabled="item.disabled || undefined" :title="item.title" tabindex="-1" @click="choose(item)">{{ item.label }}</button>
      </li>
    </ul>
  </Teleport>
</template>

<style scoped>
.ctx { position: fixed; z-index: 1000; min-width: 160px; margin: 0; padding: 4px; list-style: none; background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; box-shadow: 0 6px 20px rgba(0, 0, 0, .25); }
button { all: unset; box-sizing: border-box; display: block; width: 100%; padding: 5px 10px; border-radius: 4px; cursor: pointer; }
button:hover:not(:disabled), button:focus-visible { background: var(--bg-selected); }
button:disabled { opacity: .5; cursor: default; }
</style>
