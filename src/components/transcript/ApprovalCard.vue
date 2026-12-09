<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ChatMessage } from '../../model/types'
import { t } from '../../i18n'

type Approval = Extract<ChatMessage, { kind: 'approval' }>
const props = defineProps<{ item: Approval; root?: string; agent?: string }>()
const emit = defineEmits<{ decide: [mode: 'once' | 'task' | 'deny'] }>()

const allowOnce = ref<HTMLButtonElement>()
// A pending request blocks the agent, so move keyboard focus to it as it appears (this also makes screen readers read it).
onMounted(() => { if (props.item.state === 'pending') allowOnce.value?.focus({ preventScroll: false }) })
const command = computed(() => (typeof props.item.input.command === 'string' ? props.item.input.command : undefined))
const description = computed(() => (typeof props.item.input.description === 'string' ? props.item.input.description : undefined))
const rest = computed(() => JSON.stringify(props.item.input, null, 2))
const result = computed(() => ({ allowed: props.item.remembered ? t('approval.allowed.task') : t('approval.allowed'), denied: t('approval.denied'), cancelled: t('approval.cancelled') } as Record<string, string>)[props.item.state])
// The sentence has the tool name in bold in the middle, so translate it whole and split around a marker.
const wants = computed(() => t('approval.wants', { agent: props.agent ?? 'Claude Code', tool: '\u0000' }).split('\u0000'))
</script>

<template>
  <div class="approval" :class="item.state" role="group" :aria-label="t('approval.group', { tool: item.toolName })">
    <p v-if="item.state === 'pending'" class="ask">
      {{ wants[0] }}<b>{{ item.toolName }}</b>{{ wants[1] }}
    </p>
    <p v-else class="ask dim">{{ result }}</p>

    <p v-if="description" class="desc">{{ description }}</p>
    <pre v-if="command" class="cmd"><span>$ </span>{{ command }}</pre>
    <pre v-else class="cmd">{{ rest }}</pre>

    <div v-if="item.state === 'pending'" class="buttons">
      <button ref="allowOnce" class="primary" data-allow @click="emit('decide', 'once')">{{ t('approval.allowOnce') }}</button>
      <button aria-describedby="approval-task-hint" @click="emit('decide', 'task')">{{ t('approval.allowTask') }}</button>
      <button class="deny" data-deny @click="emit('decide', 'deny')">{{ t('approval.deny') }}</button>
      <span id="approval-task-hint" class="sr-only">{{ t('approval.allowTask.hint') }}</span>
    </div>
  </div>
</template>

<style scoped>
.approval { padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.approval.pending { background: color-mix(in srgb, var(--c-await) 12%, transparent); }
p { margin: 0; }
.ask { font-weight: 600; }
.dim { color: var(--fg-dim); font-weight: 400; }
.desc { color: var(--fg-dim); }
.cmd { margin: 0; padding: 8px 10px; font: 0.923rem ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; background: var(--bg-hover); border: 1px solid var(--border); border-radius: 6px; }
.cmd span { color: var(--c-running); }
.buttons { display: flex; gap: 8px; flex-wrap: wrap; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button:hover { border-color: var(--c-running); }
button.primary { background: var(--c-running); border-color: var(--c-running); color: var(--on-accent); }
button.deny { color: var(--c-error); }
</style>
