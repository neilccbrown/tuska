<script setup lang="ts">
import { computed, ref } from 'vue'
import { displayFor } from '../../model/display'
import { summarizeInput } from '../../model/events'
import type { ChatMessage } from '../../model/types'
import Markdown from '../Markdown.vue'
import StatusIcon from '../StatusIcon.vue'
import ToolBody from './ToolBody.vue'

const props = defineProps<{ item: ChatMessage; showHidden: boolean; root?: string }>()

const mode = computed(() => displayFor(props.item))
const open = ref(mode.value === 'shown')

const rel = (s: string) => (props.root ? s.split(props.root + '/').join('') : s)
const firstLine = (s: string) => {
  const l = s.trim().split('\n')[0]
  return l.length > 100 ? l.slice(0, 100) + '…' : l
}

/** User/assistant/error text has no header when shown; every other kind always has one. */
const isText = computed(() => ['user', 'assistant', 'error'].includes(props.item.kind))
const hasHeader = computed(() => !isText.value || mode.value !== 'shown')

const headline = computed(() => {
  const m = props.item
  switch (m.kind) {
    case 'tool': return `${m.name} ${rel(summarizeInput(m.input))}`
    case 'thinking': return `Thinking — ${firstLine(m.text)}`
    case 'verification': return `Verification — ${firstLine(m.text)}`
    case 'session': return `Session started · ${m.model} · ${m.toolCount} tools`
    case 'summary': {
      const bits = [m.ok ? 'Done' : 'Failed', `${(m.durationMs / 1000).toFixed(1)}s`, `$${m.costUsd.toFixed(3)}`, `${m.turns} turns`]
      if (m.denials.length) bits.push(`${m.denials.length} denied`)
      return bits.join(' · ')
    }
    default: return firstLine(m.text)
  }
})
const toolStatus = computed(() => (props.item.kind === 'tool' ? ({ running: 'running', ok: 'done', error: 'error' } as const)[props.item.status] : undefined))
const visible = computed(() => mode.value !== 'hidden' || props.showHidden)
</script>

<template>
  <div v-if="visible" class="item" :class="[item.kind, { hidden: mode === 'hidden', boxed: !isText }]">
    <button v-if="hasHeader" class="head" :aria-expanded="open" @click="open = !open">
      <span class="chev" :class="{ closed: !open }">▾</span>
      <StatusIcon v-if="toolStatus" :status="toolStatus" />
      <span class="title">{{ headline }}</span>
      <span v-if="mode === 'hidden'" class="badge">hidden</span>
    </button>

    <div v-if="!hasHeader || open" class="content">
      <div v-if="item.kind === 'user'" class="plain user-bubble">{{ item.text }}</div>
      <div v-else-if="item.kind === 'error'" class="plain error">{{ item.text }}</div>
      <Markdown v-else-if="item.kind === 'assistant'" :source="item.text" />
      <Markdown v-else-if="item.kind === 'thinking'" class="dim" :source="item.text" />
      <Markdown v-else-if="item.kind === 'verification'" class="pad" :source="item.text" />
      <ToolBody v-else-if="item.kind === 'tool'" :tool="item" :root="root" />
      <div v-else-if="item.kind === 'session'" class="plain dim">{{ item.model }} · {{ item.toolCount }} tools · {{ item.cwd }}</div>
      <ul v-else-if="item.kind === 'summary'" class="denials">
        <li v-if="!item.denials.length" class="dim">No permission denials.</li>
        <li v-for="(d, i) in item.denials" :key="i">Denied: <b>{{ d.tool }}</b> {{ rel(d.detail) }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
/* The transcript is a scrolling flex column. Without this, items with overflow:hidden (the boxed ones)
   are allowed to shrink to zero height when the content is taller than the pane. */
.item { flex: none; }
.item.user { align-self: flex-end; max-width: 80%; }
.user-bubble { background: var(--bg-selected); padding: 8px 12px; border-radius: 10px; }
.plain { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.error { color: var(--c-error); }
.dim { color: var(--fg-dim); }
.pad { padding: 8px 10px; }
.boxed { border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.boxed.hidden { opacity: .6; border-style: dashed; }
.head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 7px; width: 100%; padding: 4px 8px; cursor: pointer; font-size: 12px; color: var(--fg-dim); }
.boxed .head:hover { background: var(--bg-hover); }
.item:not(.boxed) .head { padding: 0; }
.title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; }
.tool .title { color: var(--fg); }
.chev { display: inline-block; width: 10px; transition: transform .12s; }
.chev.closed { transform: rotate(-90deg); }
.badge { font-size: 10px; text-transform: uppercase; border: 1px solid var(--border); border-radius: 3px; padding: 0 4px; }
.boxed .content { border-top: 1px solid var(--border); }
.denials { margin: 0; padding: 6px 10px 6px 26px; font-size: 12px; }
.content { min-width: 0; }
</style>
