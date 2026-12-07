<script setup lang="ts">
import type { TaskStatus } from '../model/types'
defineProps<{ status: TaskStatus }>()
const labels: Record<TaskStatus, string> = {
  idle: 'Idle',
  running: 'Running',
  background: 'Waiting on background work',
  'awaiting-input': 'Awaiting input',
  error: 'Error',
  done: 'Done',
}
</script>

<template>
  <svg class="status" :class="status" viewBox="0 0 16 16" width="16" height="16" role="img" :aria-label="labels[status]">
    <title>{{ labels[status] }}</title>
    <circle v-if="status === 'idle'" cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.5" />
    <path v-else-if="status === 'running' || status === 'background'" class="spin" :class="{ slow: status === 'background' }" d="M8 2a6 6 0 1 0 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    <g v-else-if="status === 'awaiting-input'">
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="M6.2 6.3a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.3v.1" stroke="var(--on-accent)" stroke-width="1.5" stroke-linecap="round" fill="none" />
    </g>
    <g v-else-if="status === 'error'">
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="M5.5 5.5l5 5m0-5l-5 5" stroke="var(--on-accent)" stroke-width="1.6" stroke-linecap="round" />
    </g>
    <g v-else>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="M5.2 8.2l2 2 3.6-4" stroke="var(--on-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none" />
    </g>
  </svg>
</template>

<style scoped>
.status { flex: none; }
.idle { color: var(--c-idle); }
.running { color: var(--c-running); }
.background { color: var(--c-running); }
.awaiting-input { color: var(--c-await); }
.error { color: var(--c-error); }
.done { color: var(--c-done); }
.spin { transform-origin: 8px 8px; animation: spin 0.9s linear infinite; }
.spin.slow { animation-duration: 3.5s; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
