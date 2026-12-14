<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { readPref, writePref } from '../model/uiPrefs'
import type { CiRun } from '../platform'
import CiRunSection from './CiRunSection.vue'

/** Repositories whose CI runs to show (one or two), one section each, top to bottom. */
const props = defineProps<{ sources: { label: string; url: string }[]; projectName: string }>()
const emit = defineEmits<{ pick: [runs: CiRun[]]; cancel: [] }>()

/** The runs ticked in each section, by repository. */
const ticked = ref<Record<string, CiRun[]>>({})
const chosen = computed(() => props.sources.flatMap((s) => ticked.value[s.url] ?? []))

// With two sources, the divider between them sets the top one's share of the height, which is remembered.
const KEY = 'tuska.ciRunsSplit'
const MIN = 80 // px that either section keeps
function savedShare(): number | undefined {
  const n = Number(readPref(KEY))
  return n > 0 && n < 1 ? n : undefined
}
const share = ref(savedShare() ?? 0.5)
const dragging = ref(false)
const panes = ref<HTMLElement>()
const rows = computed(() => (props.sources.length > 1 ? `minmax(0, ${share.value}fr) 3px minmax(0, ${1 - share.value}fr)` : undefined))

/** Puts the divider `y` pixels below the top of the sections. */
function moveTo(y: number) {
  const height = panes.value!.clientHeight - 3
  if (height < 2 * MIN) return
  share.value = Math.min(Math.max(y, MIN), height - MIN) / height
  writePref(KEY, String(share.value))
}
function onDown(e: PointerEvent) {
  e.preventDefault() // no text selection while dragging
  dragging.value = true
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
}
function onMove(e: PointerEvent) {
  if (dragging.value) moveTo(e.clientY - panes.value!.getBoundingClientRect().top)
}
function onKey(e: KeyboardEvent) {
  const step = e.key === 'ArrowUp' ? -20 : e.key === 'ArrowDown' ? 20 : 0
  if (!step) return
  e.preventDefault()
  moveTo(share.value * (panes.value!.clientHeight - 3) + step)
}
</script>

<template>
  <div class="ci-runs">
    <div class="head">
      <button class="close" type="button" :aria-label="t('issues.cancel.aria')" :title="t('common.cancel')" @click="emit('cancel')">✕</button>
      <h2>{{ t('ciRuns.title') }}</h2>
      <p class="sub">{{ projectName }}</p>
    </div>
    <div ref="panes" class="panes" :class="{ dragging }" :style="{ gridTemplateRows: rows }">
      <template v-for="(s, i) in sources" :key="s.url">
        <div v-if="i" class="divider" role="separator" aria-orientation="horizontal" tabindex="0" :aria-label="t('a11y.resize')" :aria-valuemin="0" :aria-valuemax="100" :aria-valuenow="Math.round(share * 100)"
             @pointerdown="onDown" @pointermove="onMove" @lostpointercapture="dragging = false" @keydown="onKey" />
        <CiRunSection :url="s.url" :label="sources.length > 1 ? s.label : undefined" @ticked="ticked[s.url] = $event" />
      </template>
    </div>
    <div class="foot">
      <button class="primary" type="button" :disabled="!chosen.length" @click="emit('pick', chosen)">{{ t('issues.fix') }}</button>
    </div>
  </div>
</template>

<style scoped>
.ci-runs { display: flex; flex-direction: column; height: 100%; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; font: inherit; cursor: pointer; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); }
.close:hover { border-color: var(--c-running); }
.panes { flex: 1; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr); }
.panes.dragging { cursor: row-resize; user-select: none; }
.divider { position: relative; z-index: 1; cursor: row-resize; touch-action: none; background: var(--border); }
.divider::before { content: ''; position: absolute; left: 0; right: 0; top: -3px; bottom: -3px; } /* easier to grab than 3px */
.divider:hover, .divider:focus-visible, .dragging .divider { background: var(--c-running); }
.divider:focus { outline: none; }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.foot { flex: none; padding: 12px 20px; border-top: 1px solid var(--border); }
.foot button { width: 100%; padding: 8px 16px; font: inherit; font-weight: 600; cursor: pointer; border: 1px solid var(--c-running); border-radius: 6px; background: var(--c-running); color: var(--on-accent); }
.foot button:hover:enabled { filter: brightness(1.12); }
.foot button:disabled { cursor: default; border-color: var(--border); background: var(--bg-hover); color: var(--fg-dim); }
.sub { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
</style>
