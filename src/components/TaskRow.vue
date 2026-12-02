<script setup lang="ts">
import { costTooltip, formatUsd, taskCost } from '../model/cost'
import { taskLabel } from '../model/taskLabel'
import type { Task } from '../model/types'
import StatusIcon from './StatusIcon.vue'

defineProps<{ task: Task; selected: boolean }>()
</script>

<template>
  <button class="task" :class="{ selected, archived: task.archived }" :title="task.description ? `${task.name}: ${task.description}` : task.name">
    <StatusIcon :status="task.status" />
    <span class="name">{{ taskLabel(task) }}</span>
    <span v-if="taskCost(task).prompts" class="cost" :title="costTooltip(taskCost(task))">{{ formatUsd(taskCost(task).usd) }}</span>
  </button>
</template>

<style scoped>
.task { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; cursor: pointer; padding: 5px 10px 5px 30px; }
.task:hover { background: var(--bg-hover); }
.task.selected { background: var(--bg-selected); }
.task.archived { padding-left: 44px; color: var(--fg-dim); }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cost { flex: none; font-size: 11px; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
</style>
