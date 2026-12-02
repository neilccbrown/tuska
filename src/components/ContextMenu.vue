<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

export interface MenuItem {
  label: string
  disabled?: boolean
  /** Explains why an item is disabled. */
  title?: string
  onSelect: () => void
}

const props = defineProps<{ items: MenuItem[]; x: number; y: number }>()
const emit = defineEmits<{ close: [] }>()

const menu = ref<HTMLElement>()
const pos = ref({ x: props.x, y: props.y })

function onOutside(e: Event) {
  if (!menu.value?.contains(e.target as Node)) emit('close')
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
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
})

function choose(item: MenuItem) {
  if (item.disabled) return
  emit('close')
  item.onSelect()
}
</script>

<template>
  <Teleport to="body">
    <ul ref="menu" class="ctx" role="menu" :style="{ left: pos.x + 'px', top: pos.y + 'px' }" @contextmenu.prevent>
      <li v-for="item in items" :key="item.label" role="none">
        <button role="menuitem" :disabled="item.disabled" :title="item.title" @click="choose(item)">{{ item.label }}</button>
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
