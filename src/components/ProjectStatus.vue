<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectStats } from '../model/store'

const props = defineProps<{ stats?: ProjectStats; supported: boolean }>()

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

const issues = computed(() => (props.stats?.issues === undefined ? undefined : `${plural(props.stats.issues, 'open issue')}`))
const ci = computed(() => {
  const s = props.stats
  if (!s || s.ciQueued === undefined || s.ciRunning === undefined) return undefined
  if (!s.ciQueued && !s.ciRunning) return 'CI idle'
  return `CI: ${s.ciRunning} running, ${s.ciQueued} queued`
})
const ciUrl = computed(() => (props.stats?.ciRepo ? `https://github.com/${props.stats.ciRepo}/actions` : undefined))
const problems = computed(() => Object.values(props.stats?.errors ?? {}).filter(Boolean))
const title = computed(() => {
  const s = props.stats
  if (!s) return ''
  const lines = []
  if (s.issuesRepo) lines.push(`Issues: ${s.issuesRepo}`)
  if (s.ciRepo) lines.push(`CI: ${s.ciRepo}`)
  const stuck = (s.ciStale ?? []).map((r) => `Ignored: "${r.name}" has been ${r.status === 'queued' ? 'queued' : 'running'} since ${r.createdAt.slice(0, 10)} (stuck?)`)
  return [...lines, ...stuck, ...problems.value, s.failure].filter(Boolean).join('\n')
})
</script>

<template>
  <div v-if="supported" class="status" :class="{ stale: stats?.loading }" :title="title">
    <template v-if="!stats || (stats.loading && issues === undefined && ci === undefined)">Loading…</template>
    <template v-else>
      <span v-if="issues">{{ issues }}</span>
      <span v-if="issues && ci" class="sep">·</span>
      <a v-if="ci && ciUrl" class="ci-link" :class="{ busy: stats?.ciRunning || stats?.ciQueued }" :href="ciUrl" target="_blank" rel="noopener noreferrer">{{ ci }}</a>
      <span v-else-if="ci" :class="{ busy: stats?.ciRunning || stats?.ciQueued }">{{ ci }}</span>
      <span v-if="problems.length || stats?.failure" class="warn">{{ issues || ci ? ' (some figures unavailable)' : 'status unavailable' }}</span>
    </template>
  </div>
</template>

<style scoped>
.status { padding: 0 10px 4px 30px; font-size: 0.846rem; color: var(--fg-dim); display: flex; gap: 5px; flex-wrap: wrap; }
.stale { opacity: .7; }
.ci-link { color: inherit; text-decoration: none; }
.ci-link:hover { text-decoration: underline; }
.busy { color: var(--c-running); }
.warn { color: var(--c-await); }
</style>
