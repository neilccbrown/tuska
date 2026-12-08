<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../i18n'
import type { CiRun } from '../platform'

const props = defineProps<{ state: CiRun['state'] }>()
const label = computed(() => t(`ciRuns.${props.state}`))
</script>

<template>
  <svg class="ci-state" :class="state" viewBox="0 0 16 16" width="18" height="18" role="img" :aria-label="label">
    <title>{{ label }}</title>
    <circle cx="8" cy="8" r="6.5" :fill="state === 'passed' || state === 'failed' ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.5" />
    <path v-if="state === 'passed'" d="M5.2 8.2l2 2 3.6-4" stroke="var(--on-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none" />
    <path v-else-if="state === 'failed'" d="M5.5 5.5l5 5m0-5l-5 5" stroke="var(--on-accent)" stroke-width="1.6" stroke-linecap="round" />
    <circle v-else-if="state === 'pending'" cx="8" cy="8" r="2.5" fill="currentColor" />
    <path v-else-if="state === 'cancelled'" d="M4 12l8-8" stroke="currentColor" stroke-width="1.5" />
    <path v-else d="M5 8h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
  </svg>
</template>

<style scoped>
.ci-state { flex: none; }
.passed { color: var(--c-done); }
.failed { color: var(--c-error); }
.pending { color: var(--c-await); }
.cancelled, .skipped { color: var(--c-idle); }
</style>
