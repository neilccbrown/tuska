<script setup lang="ts">
import { computed } from 'vue'
import { costTooltip, formatUsd, taskCost, taskUsageLabel } from '../model/cost'
import { now } from '../model/clock'
import { harnessOf } from '../model/harness'
import { cacheWarning } from '../model/promptCache'
import { repoStates, usage } from '../model/store'
import { taskLabel } from '../model/taskLabel'
import { t } from '../i18n'
import type { Task } from '../model/types'
import StatusIcon from './StatusIcon.vue'

const props = defineProps<{ task: Task; selected: boolean }>()

// "~3%" of a 5-hour window once the conversion is calibrated; until then nothing is shown. The window is Claude's, so
// other agents show the dollars they report instead (and nothing if they report none).
const cost = computed(() => taskCost(props.task))
const badge = computed(() => {
  if (!cost.value.prompts) return undefined
  if (harnessOf(props.task) !== 'claude') return cost.value.usd > 0 ? { text: formatUsd(cost.value.usd), title: costTooltip(cost.value) } : undefined
  const label = taskUsageLabel(cost.value, usage.value)
  return label.calibrating ? undefined : { text: label.text, title: costTooltip(cost.value, usage.value) }
})

/** The red bar warning that the conversation's prompt cache is about to expire. */
const expiry = computed(() => {
  const w = props.task.archived ? undefined : cacheWarning(props.task.promptCache, now.value)
  if (!w) return undefined
  const title = w.expired ? t('task.cache.expired') : w.minutes ? t('task.cache.expiresIn', { minutes: w.minutes }) : t('task.cache.expiring')
  return { height: `${w.fraction * 100}%`, title }
})

const finishTitle = computed(() => {
  const until = t(`done.until.${props.task.finish?.mode ?? 'ci'}`)
  return props.task.status === 'running' ? `Will archive once the agent finishes and ${until}` : t('chat.done.willArchive', { until })
})

const unsaved = computed(() => {
  const r = repoStates.value[props.task.id]
  if (!r || props.task.archived) return undefined
  const parts = []
  if (r.uncommitted) parts.push(`${r.uncommitted} uncommitted change${r.uncommitted === 1 ? '' : 's'}`)
  if (r.unpushed) parts.push(`${r.unpushed} unpushed commit${r.unpushed === 1 ? '' : 's'}`)
  return parts.length ? parts.join(', ') : undefined
})

/** Lines added / removed as a PR against upstream main would show them (same figures as the chat header). */
const diff = computed(() => {
  const r = repoStates.value[props.task.id]
  if (!r || props.task.archived || (!r.added && !r.removed)) return undefined
  return { added: r.added ?? 0, removed: r.removed ?? 0 }
})
const diffTitle = computed(() => {
  const d = diff.value
  if (!d) return ''
  return `${d.added} added, ${d.removed} removed compared with upstream main${unsaved.value ? ` (${unsaved.value})` : ''}`
})
</script>

<template>
  <button class="task" :class="{ selected, archived: task.archived }" :title="task.description ? `${task.name}: ${task.description}` : task.name">
    <span class="state">
      <svg v-if="task.finish" class="finishing" :class="{ working: task.status === 'running' }" viewBox="0 0 16 16" width="16" height="16" role="img" :aria-label="finishTitle">
        <title>{{ finishTitle }}</title>
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
      <StatusIcon v-else :status="task.finishCiFailed ? 'error' : task.status" />
      <span v-if="expiry" class="expiry" data-testid="cache-expiry" role="img" :aria-label="expiry.title" :title="expiry.title"><span class="fill" :style="{ height: expiry.height }" /></span>
    </span>
    <span class="name">{{ taskLabel(task) }}</span>
    <span v-if="diff" class="diffstat" data-testid="task-diffstat" :title="diffTitle"><span class="add" aria-hidden="true">+{{ diff.added }}</span><span class="del" aria-hidden="true">-{{ diff.removed }}</span><span class="sr-only">{{ diff.added }} lines added, {{ diff.removed }} removed</span></span>
    <span v-if="badge" class="cost" :title="badge.title">{{ badge.text }}</span>
  </button>
</template>

<style scoped>
.task { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; cursor: pointer; padding: 5px 10px 5px 30px; }
.task:hover { background: var(--bg-hover); }
.task.selected { background: var(--bg-selected); }
.task.archived { padding-left: 44px; color: var(--fg-dim); }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.state { flex: none; position: relative; display: flex; width: 16px; height: 16px; }
/* In the gap beside the icon, growing upwards, so nothing moves when it appears. The bar is thin and may be short, so
   what can be hovered is the whole height of the gap. */
.expiry { position: absolute; left: 100%; top: 0; width: 7px; height: 100%; }
.expiry .fill { position: absolute; left: 2px; bottom: 0; width: 3px; background: var(--c-error); }
.finishing { flex: none; color: var(--c-await-text); }
.finishing.working { animation: spin 1.6s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.diffstat { flex: none; display: flex; flex-direction: column; align-items: flex-end; font-size: 0.65rem; line-height: 0.95; font-variant-numeric: tabular-nums; }
.diffstat .add { color: var(--c-done); }
.diffstat .del { color: var(--c-error); }
.cost { flex: none; font-size: 0.846rem; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
</style>
