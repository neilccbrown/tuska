<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { displayFor } from '../../model/display'
import { classifyCommand } from '../../model/commandKind'
import { summarizeInput } from '../../model/events'
import type { ChatMessage } from '../../model/types'
import { t } from '../../i18n'
import Markdown from '../Markdown.vue'
import StatusIcon from '../StatusIcon.vue'
import ApprovalCard from './ApprovalCard.vue'
import QuestionCard from './QuestionCard.vue'
import { parseQuestions, QUESTION_TOOL } from '../../model/questions'
import ToolBody from './ToolBody.vue'

const props = defineProps<{ item: ChatMessage; root?: string; agent?: string }>()
const emit = defineEmits<{ decide: [item: Extract<ChatMessage, { kind: 'approval' }>, mode: 'once' | 'task' | 'deny' | { answers: Record<string, string> }] }>()

const mode = computed(() => displayFor(props.item))
const open = ref(mode.value === 'shown')
// An approval card folds into a one-line history entry once it has been answered.
watch(() => (props.item.kind === 'approval' ? props.item.state : undefined), (s, was) => { if (was === 'pending' && s) open.value = false })

const rel = (s: string) => (props.root ? s.split(props.root + '/').join('') : s)
const firstLine = (s: string) => {
  const l = s.trim().split('\n')[0]
  return l.length > 100 ? l.slice(0, 100) + '…' : l
}

/** User/assistant/error text has no header when shown; every other kind always has one. */
const isText = computed(() => ['user', 'assistant', 'error', 'note'].includes(props.item.kind))
const hasHeader = computed(() => !isText.value || mode.value !== 'shown')

const headline = computed(() => {
  const m = props.item
  switch (m.kind) {
    case 'tool': return `${m.name} ${rel(summarizeInput(m.input))}`
    case 'thinking': return t('head.thinking', { text: firstLine(m.text) })
    // Once opened, the body below already starts with this line, so the header drops it.
    case 'verification': return open.value ? t('head.verification') : t('head.verification.text', { text: firstLine(m.text) })
    case 'approval': {
      if (m.toolName === QUESTION_TOOL) {
        const what = parseQuestions(m.input)[0]?.question ?? t('head.q.fallback')
        return t(({ pending: 'head.q.pending', allowed: 'head.q.answered', denied: 'head.q.skipped', cancelled: 'head.q.cancelled' } as const)[m.state], { what })
      }
      const what = `${m.toolName} ${rel(summarizeInput(m.input))}`
      return t(({ pending: 'head.perm.pending', allowed: m.remembered ? 'head.perm.allowedTask' : 'head.perm.allowed', denied: 'head.perm.denied', cancelled: 'head.perm.cancelled' } as const)[m.state], { what })
    }
    case 'session': return t('head.session', { model: m.model, tools: m.toolCount }) + (m.permissionMode ? t('head.session.mode', { mode: m.permissionMode }) : '')
    case 'summary': {
      const bits = [m.ok ? t('head.summary.done') : t('head.summary.failed'), `${(m.durationMs / 1000).toFixed(1)}s`, `$${m.costUsd.toFixed(3)}`, t('head.summary.turns', { n: m.turns })]
      if (m.denials.length) bits.push(t('head.summary.denied', { n: m.denials.length }))
      return bits.join(' · ')
    }
    default: return firstLine(m.text)
  }
})
const toolStatus = computed(() => (props.item.kind === 'tool' ? ({ running: 'running', ok: 'done', error: 'error' } as const)[props.item.status] : props.item.kind === 'approval' && props.item.state === 'pending' ? ('awaiting-input' as const) : undefined))
/** Folded tool calls render as a compact chip; opening one turns it into a full-width box. */
const isChip = computed(() => props.item.kind === 'tool' && !open.value)
/** What a Bash call does (read / search / write / other), used to colour its chip. */
const bashKind = computed(() => {
  const m = props.item
  if (m.kind !== 'tool' || m.name !== 'Bash') return undefined
  const cmd = typeof m.input.command === 'string' ? m.input.command : typeof m.input.detail === 'string' ? m.input.detail : ''
  return cmd ? classifyCommand(cmd) : undefined
})
</script>

<template>
  <div class="item" :class="[item.kind, { pending: item.kind === 'approval' && item.state === 'pending', boxed: !isText && !isChip, wide: item.kind === 'tool' && open }]">
    <button v-if="isChip && item.kind === 'tool'" class="chip" :class="[{ running: item.status === 'running' }, bashKind && `kind-${bashKind}`]" :data-kind="bashKind" :title="bashKind || headline" @click="open = true">
      <span class="play">▶</span>{{ item.name }}
    </button>

    <button v-else-if="hasHeader" class="head" :aria-expanded="open" @click="open = !open">
      <span class="chev" :class="{ closed: !open }">▾</span>
      <StatusIcon v-if="toolStatus" :status="toolStatus" />
      <span class="title">{{ headline }}</span>
    </button>

    <div v-if="!isChip && (!hasHeader || open)" class="content">
      <div v-if="item.kind === 'user'" class="plain user-bubble">{{ item.text }}</div>
      <div v-else-if="item.kind === 'error'" class="plain error">{{ item.text }}</div>
      <div v-else-if="item.kind === 'note'" class="note"><b>{{ item.label }}</b><span v-if="item.pending" class="dim"> — checking…</span><Markdown v-else :source="item.text" /></div>
      <Markdown v-else-if="item.kind === 'assistant'" :source="item.text" />
      <Markdown v-else-if="item.kind === 'thinking'" class="dim" :source="item.text" />
      <Markdown v-else-if="item.kind === 'verification'" class="pad" :source="item.text" />
      <ToolBody v-else-if="item.kind === 'tool'" :tool="item" :root="root" />
      <QuestionCard v-else-if="item.kind === 'approval' && item.toolName === QUESTION_TOOL" :item="item" @decide="emit('decide', item, $event)" />
      <ApprovalCard v-else-if="item.kind === 'approval'" :item="item" :root="root" :agent="agent" @decide="emit('decide', item, $event)" />
      <div v-else-if="item.kind === 'session'" class="plain dim">{{ item.model }} · {{ item.toolCount }} tools · {{ item.cwd }}</div>
      <ul v-else-if="item.kind === 'summary'" class="denials">
        <li v-if="!item.denials.length" class="dim">{{ t('head.noDenials') }}</li>
        <li v-for="(d, i) in item.denials" :key="i">{{ t('head.denied') }} <b>{{ d.tool }}</b> {{ rel(d.detail) }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
/* The transcript is a scrolling flex column. Without this, items with overflow:hidden (the boxed ones)
   are allowed to shrink to zero height when the content is taller than the pane. */
.item { flex: none; }
/* An opened tool call takes its own line even inside the wrapping row of chips. */
.item.wide { width: 100%; min-width: 0; }
.chip { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px 2px 7px; border: 1px solid var(--border); border-radius: 999px; font: 0.923rem ui-monospace, monospace; color: var(--fg-dim); cursor: pointer; }
.chip:hover, .chip:focus-visible { background: var(--bg-hover); color: var(--fg); border-color: var(--c-running); }
.chip.kind-read { --kind: var(--c-running); }
.chip.kind-search { --kind: var(--c-await); }
.chip.kind-write { --kind: var(--c-error); }
.chip.kind-run { --kind: var(--c-done); }
.chip[class*='kind-'] { border-color: color-mix(in srgb, var(--kind) 55%, var(--border)); background: color-mix(in srgb, var(--kind) 12%, transparent); }
.chip[class*='kind-'] .play { color: var(--kind); }
.chip[class*='kind-']:hover, .chip[class*='kind-']:focus-visible { border-color: var(--kind); background: color-mix(in srgb, var(--kind) 22%, transparent); }
.play { font-size: 0.615rem; color: var(--c-running); }
.chip.running .play { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .2; } }
.item.user { align-self: flex-end; max-width: 80%; }
.user-bubble { background: var(--bg-selected); padding: 8px 12px; border-radius: 10px; }
.plain { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.error { color: var(--c-error); }
.note { border-left: 3px solid var(--c-running); padding: 2px 10px; color: var(--fg-dim); }
.note :deep(p) { margin: 2px 0; }
.dim { color: var(--fg-dim); }
.pad { padding: 8px 10px; }
.boxed.pending { border-color: var(--c-await); }
.boxed { border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 7px; width: 100%; padding: 4px 8px; cursor: pointer; font-size: 0.923rem; color: var(--fg-dim); }
.boxed .head:hover { background: var(--bg-hover); }
.item:not(.boxed) .head { padding: 0; }
.title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; }
.tool .title { color: var(--fg); }
.chev { display: inline-block; width: 10px; transition: transform .12s; }
.chev.closed { transform: rotate(-90deg); }
.boxed .content { border-top: 1px solid var(--border); }
.denials { margin: 0; padding: 6px 10px 6px 26px; font-size: 0.923rem; }
.content { min-width: 0; }
</style>
