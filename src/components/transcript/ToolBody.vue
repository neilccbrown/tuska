<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { summarizeInput } from '../../../electron/agentEvents'
import { t } from '../../i18n'
import { platform } from '../../platform'
import { harnessFor } from '../../model/settings'
import { selected } from '../../model/store'
import type { ChatMessage } from '../../model/types'
import DiffView from './DiffView.vue'

type Tool = Extract<ChatMessage, { kind: 'tool' }>
const props = defineProps<{ tool: Tool; root?: string }>()

const str = (k: string) => (typeof props.tool.input[k] === 'string' ? (props.tool.input[k] as string) : '')

/** Diff lines for edits: the real patch when we have it, otherwise built from old/new strings. */
const diff = computed<string[] | undefined>(() => {
  if (props.tool.patch) return props.tool.patch
  const o = str('old_string'), n = str('new_string')
  if (props.tool.name === 'Edit' && (o || n)) return [...o.split('\n').map((l) => `-${l}`), ...n.split('\n').map((l) => `+${l}`)]
})
/**
 * A high-level account of what a Bash call was for. Written by a small model run, but only once the user opens the
 * call (this component only exists while it is open) and cached on the message so it is never paid for twice.
 */
const summarizing = ref(false)
const summaryFailed = ref(false)
async function summarize() {
  const t = props.tool
  const command = str('command') || str('detail')
  if (t.name !== 'Bash' || t.trimmed || t.summary || summarizing.value || t.status === 'running' || !command) return
  summarizing.value = true
  summaryFailed.value = false
  try {
    t.summary = (await platform.summarizeCommand({ command, description: str('description') || undefined, output: t.output, failed: t.status === 'error', harness: harnessFor(selected.value?.project) })).summary
  } catch {
    summaryFailed.value = true
  } finally {
    summarizing.value = false
  }
}
onMounted(summarize)
watch(() => props.tool.status, summarize) // opened while still running: summarize once it has finished
/** Shown instead of a blank area while a tool is running or when it returned nothing. */
const placeholder = computed(() => (props.tool.status === 'running' ? 'Running…' : '(no output)'))
const todos = computed(() => {
  const t = props.tool.input.todos
  return Array.isArray(t) ? (t as { content: string; status: string }[]) : undefined
})
</script>

<template>
  <div class="body">
    <template v-if="tool.trimmed">
      <div v-if="tool.summary" class="summary">{{ tool.summary }}</div>
      <pre class="out in">{{ summarizeInput(tool.input) || JSON.stringify(tool.input, null, 2) }}</pre>
      <div class="note">{{ t('tool.trimmed') }}</div>
    </template>
    <DiffView v-else-if="diff" :lines="diff" />
    <template v-else-if="tool.name === 'Write'">
      <pre class="out">{{ str('content') }}</pre>
    </template>
    <template v-else-if="tool.name === 'Bash'">
      <div v-if="tool.summary || tool.input.description || summarizing" class="summary" :class="{ pending: !tool.summary }">{{ tool.summary || (typeof tool.input.description === 'string' ? tool.input.description : '') || 'Summarizing…' }}</div>
      <pre class="out"><span class="cmd">$ {{ str('command') || str('detail') }}</span>{{ tool.output ? '\n' + tool.output : '' }}</pre>
      <div v-if="!tool.output" class="note">{{ placeholder }}</div>
    </template>
    <ul v-else-if="todos" class="todos">
      <li v-for="(t, i) in todos" :key="i" :class="t.status">{{ t.status === 'completed' ? '☑' : '☐' }} {{ t.content }}</li>
    </ul>
    <template v-else>
      <pre class="out in">{{ JSON.stringify(tool.input, null, 2) }}</pre>
      <pre v-if="tool.output" class="out">{{ tool.output }}</pre>
      <div v-else class="note">{{ placeholder }}</div>
    </template>
  </div>
</template>

<style scoped>
.out { margin: 0; padding: 8px 10px; font: 0.923rem ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 280px; overflow: auto; }
.in { color: var(--fg-dim); }
.cmd { color: var(--c-running); }
.summary.pending { color: var(--fg-dim); }
.summary { padding: 6px 10px; font-size: 0.923rem; border-bottom: 1px solid var(--border); }
.note { padding: 0 10px 8px; font-size: 0.923rem; color: var(--fg-dim); }
.todos { list-style: none; margin: 0; padding: 8px 10px; }
.todos .completed { color: var(--fg-dim); text-decoration: line-through; }
</style>
