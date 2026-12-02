<script setup lang="ts">
import { ref } from 'vue'
import type { Project } from '../model/types'
import { costTooltip, formatUsd, taskCost } from '../model/cost'
import StatusIcon from './StatusIcon.vue'

defineProps<{ projects: Project[]; selectedId?: string }>()
const emit = defineEmits<{ select: [taskId: string]; 'add-task': [projectId: string] }>()

const collapsed = ref(new Set<string>())
function toggle(id: string) {
  const s = new Set(collapsed.value)
  s.has(id) ? s.delete(id) : s.add(id)
  collapsed.value = s
}
</script>

<template>
  <nav class="task-list">
    <section v-for="p in projects" :key="p.id">
      <div class="project-row">
        <button class="project" :title="p.gitUrl" @click="toggle(p.id)" :aria-expanded="!collapsed.has(p.id)">
          <span class="chevron" :class="{ closed: collapsed.has(p.id) }">▾</span>
          {{ p.name }}
        </button>
        <button class="add-task" title="New task" aria-label="New task" @click="emit('add-task', p.id)">+</button>
      </div>
      <ul v-show="!collapsed.has(p.id)">
        <li v-for="t in p.tasks" :key="t.id">
          <button class="task" :class="{ selected: t.id === selectedId }" @click="emit('select', t.id)">
            <StatusIcon :status="t.status" />
            <span class="name">{{ t.name }}</span>
            <span v-if="taskCost(t).prompts" class="cost" :title="costTooltip(taskCost(t))">{{ formatUsd(taskCost(t).usd) }}</span>
          </button>
        </li>
      </ul>
    </section>
  </nav>
</template>

<style scoped>
.task-list { padding: 6px 0; user-select: none; }
ul { list-style: none; margin: 0; padding: 0; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; cursor: pointer; }
.project-row { display: flex; align-items: center; }
.project-row:hover { background: var(--bg-hover); }
.project { flex: 1; min-width: 0; padding: 6px 10px; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--fg-dim); }
.task:hover { background: var(--bg-hover); }
.add-task { width: 22px; height: 22px; margin-right: 8px; flex: none; justify-content: center; border-radius: 4px; font-size: 16px; color: var(--fg-dim); opacity: 0; }
.project-row:hover .add-task, .add-task:focus-visible { opacity: 1; }
.add-task:hover { background: var(--border); color: var(--fg); }
.chevron { display: inline-block; width: 10px; transition: transform .12s; }
.chevron.closed { transform: rotate(-90deg); }
.task { padding: 5px 10px 5px 30px; }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cost { flex: none; font-size: 11px; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
.task.selected { background: var(--bg-selected); }
</style>
