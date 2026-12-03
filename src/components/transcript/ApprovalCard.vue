<script setup lang="ts">
import { computed } from 'vue'
import type { ChatMessage } from '../../model/types'

type Approval = Extract<ChatMessage, { kind: 'approval' }>
const props = defineProps<{ item: Approval; root?: string }>()
const emit = defineEmits<{ decide: [mode: 'once' | 'task' | 'deny'] }>()

const command = computed(() => (typeof props.item.input.command === 'string' ? props.item.input.command : undefined))
const description = computed(() => (typeof props.item.input.description === 'string' ? props.item.input.description : undefined))
const rest = computed(() => JSON.stringify(props.item.input, null, 2))
const result = computed(() => ({ allowed: props.item.remembered ? 'Allowed for this task' : 'Allowed', denied: 'Denied', cancelled: 'Cancelled before it was answered' } as Record<string, string>)[props.item.state])
</script>

<template>
  <div class="approval" :class="item.state">
    <p v-if="item.state === 'pending'" class="ask">
      Claude wants to use <b>{{ item.toolName }}</b> and needs your permission:
    </p>
    <p v-else class="ask dim">{{ result }}</p>

    <p v-if="description" class="desc">{{ description }}</p>
    <pre v-if="command" class="cmd"><span>$ </span>{{ command }}</pre>
    <pre v-else class="cmd">{{ rest }}</pre>

    <div v-if="item.state === 'pending'" class="buttons">
      <button class="primary" autofocus @click="emit('decide', 'once')">Allow once</button>
      <button title="Automatically allow this exact action again for the rest of this task" @click="emit('decide', 'task')">Allow for this task</button>
      <button class="deny" @click="emit('decide', 'deny')">Deny</button>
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
button.primary { background: var(--c-running); border-color: var(--c-running); color: #fff; }
button.deny { color: var(--c-error); }
</style>
