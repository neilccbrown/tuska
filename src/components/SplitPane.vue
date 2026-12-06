<script setup lang="ts">
import { ref, watch } from 'vue'
import { t } from '../i18n'

/**
 * Two panes with a draggable divider. The `fixed` pane (left by default) has the width the divider sets; the other
 * takes the rest. With `open` false only the flexible pane is shown, and is not remounted when the other comes back.
 */
const props = withDefaults(defineProps<{ initial?: number; min?: number; fixed?: 'left' | 'right'; open?: boolean; storageKey?: string }>(), { initial: 280, min: 160, fixed: 'left', open: true })
/** With a `storageKey` the width is remembered (in this browser or app) and used again next time. */
function savedWidth(): number | undefined {
  try {
    const w = Number(props.storageKey && localStorage.getItem(props.storageKey))
    return Number.isFinite(w) && w >= props.min ? w : undefined
  } catch { return undefined }
}
const width = ref(savedWidth() ?? props.initial)
watch(width, (w) => {
  if (!props.storageKey) return
  try { localStorage.setItem(props.storageKey, String(Math.round(w))) } catch { /* just not remembered */ }
})
const dragging = ref(false)
const root = ref<HTMLElement>()
const grow = () => (props.fixed === 'left' ? 1 : -1) // which way the ArrowRight key moves the divider's pane edge

function onDown(e: PointerEvent) {
  dragging.value = true
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
}
function onMove(e: PointerEvent) {
  if (!dragging.value || !root.value) return
  const rect = root.value.getBoundingClientRect()
  const w = props.fixed === 'left' ? e.clientX - rect.left : rect.right - e.clientX
  width.value = Math.min(Math.max(w, props.min), Math.max(props.min, rect.width - props.min))
}
function onUp() { dragging.value = false }
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') width.value = Math.max(props.min, width.value - 20 * grow())
  if (e.key === 'ArrowRight') width.value = Math.max(props.min, width.value + 20 * grow())
}
</script>

<template>
  <div ref="root" class="split" :class="{ dragging }">
    <div v-if="fixed === 'left'" class="pane" :style="{ width: width + 'px' }"><slot name="left" /></div>
    <div v-else class="pane flex"><slot name="left" /></div>
    <div v-if="open" class="divider" role="separator" aria-orientation="vertical" tabindex="0" :aria-label="t('a11y.resize')" :aria-valuemin="min" :aria-valuenow="Math.round(width)"
         @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @keydown="onKey" />
    <div v-if="fixed === 'left'" class="pane flex"><slot name="right" /></div>
    <div v-else-if="open" class="pane" :style="{ width: width + 'px' }"><slot name="right" /></div>
  </div>
</template>

<style scoped>
.split { display: flex; height: 100%; }
.split.dragging { cursor: col-resize; user-select: none; }
.pane { overflow: auto; flex: none; }
.pane.flex { flex: 1; min-width: 0; }
.divider { flex: none; width: 5px; margin: 0 -2px; z-index: 1; cursor: col-resize; background: transparent; position: relative; }
.divider::after { content: ''; position: absolute; left: 2px; top: 0; bottom: 0; width: 1px; background: var(--border); }
.divider:hover::after, .divider:focus-visible::after, .dragging .divider::after { background: var(--c-running); width: 2px; left: 1.5px; }
.divider:focus { outline: none; }
</style>
