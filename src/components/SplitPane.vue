<script setup lang="ts">
import { ref } from 'vue'

const props = withDefaults(defineProps<{ initial?: number; min?: number }>(), { initial: 280, min: 160 })
const width = ref(props.initial)
const dragging = ref(false)
const root = ref<HTMLElement>()

function onDown(e: PointerEvent) {
  dragging.value = true
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
}
function onMove(e: PointerEvent) {
  if (!dragging.value || !root.value) return
  const rect = root.value.getBoundingClientRect()
  width.value = Math.min(Math.max(e.clientX - rect.left, props.min), rect.width - props.min)
}
function onUp() { dragging.value = false }
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') width.value = Math.max(props.min, width.value - 20)
  if (e.key === 'ArrowRight') width.value += 20
}
</script>

<template>
  <div ref="root" class="split" :class="{ dragging }">
    <div class="pane" :style="{ width: width + 'px' }"><slot name="left" /></div>
    <div class="divider" role="separator" aria-orientation="vertical" tabindex="0"
         @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @keydown="onKey" />
    <div class="pane right"><slot name="right" /></div>
  </div>
</template>

<style scoped>
.split { display: flex; height: 100%; }
.split.dragging { cursor: col-resize; user-select: none; }
.pane { overflow: auto; flex: none; }
.pane.right { flex: 1; min-width: 0; }
.divider { flex: none; width: 5px; margin: 0 -2px; z-index: 1; cursor: col-resize; background: transparent; position: relative; }
.divider::after { content: ''; position: absolute; left: 2px; top: 0; bottom: 0; width: 1px; background: var(--border); }
.divider:hover::after, .divider:focus-visible::after, .dragging .divider::after { background: var(--c-running); width: 2px; left: 1.5px; }
.divider:focus { outline: none; }
</style>
