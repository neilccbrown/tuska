<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { jumpTo } from '../model/store'
import { t } from '../i18n'
import { ENGAGE_STARTERS } from '../model/engage'
import { starterPrompt } from '../model/settings'
import { isBusy } from '../model/taskState'
import { groupTranscript } from '../model/transcript'
import type { Task } from '../model/types'
import TranscriptItem from './transcript/TranscriptItem.vue'

/** `session` is the Engage conversation (a task-shaped record), or undefined until the first message is sent. */
const props = defineProps<{ task: Task; session?: Task; past?: Task[] }>()
const emit = defineEmits<{ send: [text?: string]; interrupt: []; close: []; finish: []; resume: [index: number] }>()
/** Unsent text, held by the task so it outlasts a task switch, a reload or a restart. */
const draft = defineModel<string>('draft', { default: '' })
/** Conversations finished before `lastAt` was recorded only know when their last prompt was sent. */
const lastMessageAt = (e: Task) => e.lastAt ?? e.runStartedAt
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const messages = computed(() => props.session?.messages ?? [])
const groups = computed(() => groupTranscript(messages.value))
const busy = computed(() => !!props.session && isBusy(props.session))
const ready = computed(() => props.task.checkout?.state === 'ready')
const root = computed(() => (props.task.checkout?.state === 'ready' ? props.task.checkout.path : undefined))
const canSend = computed(() => ready.value && !busy.value && !!draft.value.trim())

const transcript = ref<HTMLElement>()
const box = ref<HTMLTextAreaElement>()

function submit() {
  if (!canSend.value) return
  emit('send', draft.value)
  draft.value = ''
}
// Choosing a starter or an earlier engagement removes the button that was clicked, so put the cursor where the
// reply to the conversation goes.
function start(prompt: string) {
  if (ready.value && !busy.value) { emit('send', prompt); box.value?.focus() }
}
function resume(index: number) {
  emit('resume', index)
  box.value?.focus()
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit() }
}

// Follow new output only if the reader was already at the bottom.
const atBottom = () => !transcript.value || transcript.value.scrollHeight - transcript.value.scrollTop - transcript.value.clientHeight <= 2
watch(() => messages.value.length, async () => {
  const follow = atBottom() || messages.value[messages.value.length - 1]?.kind === 'user'
  await nextTick()
  if (follow) transcript.value?.scrollTo({ top: transcript.value.scrollHeight })
}, { flush: 'pre' })
// Project search asks for a message of this conversation to be shown (the pane may have only just opened).
watch([jumpTo, () => props.session?.messages.length], () => {
  const j = jumpTo.value
  if (!j || j.pane !== 'engage' || j.taskId !== props.task.id) return
  setTimeout(() => {
    const el = transcript.value?.querySelector<HTMLElement>(`[data-msg-index="${j.index}"]`)
    if (jumpTo.value === j) jumpTo.value = null
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    el.classList.add('found')
    setTimeout(() => el.classList.remove('found'), 1600)
  }, 0)
}, { immediate: true })
</script>

<template>
  <section class="engage" role="region" :aria-label="t('engage.region')">
    <header>
      <div class="title-row">
        <h2>{{ t('chat.engage') }}</h2>
        <button type="button" class="icon" :aria-label="t('engage.close')" :title="t('engage.close')" @click="emit('close')">×</button>
      </div>
      <p class="sub">{{ t('engage.sub') }}</p>
    </header>

    <div ref="transcript" class="transcript">
      <template v-if="!messages.length">
        <p v-if="!ready" class="hint">{{ t('engage.notReady') }}</p>
        <template v-else>
          <p class="hint">{{ t('engage.pick') }}</p>
          <ul class="starters">
            <li v-for="s in ENGAGE_STARTERS" :key="s.id">
              <button type="button" class="starter" :data-starter="s.id" :disabled="busy" @click="start(starterPrompt(s))">
                <strong>{{ s.label }}</strong>
                <span>{{ s.hint }}</span>
              </button>
            </li>
          </ul>
          <template v-if="past?.length">
            <p class="hint earlier">{{ t('engage.resume') }}</p>
            <ul class="earlier-list">
              <li v-for="(p, i) in past" :key="p.sessionId">
                <button type="button" class="resume" data-resume :title="t('engage.resume.title')" @click="resume(i)">{{ p.name }}<small v-if="lastMessageAt(p)"> · {{ when(lastMessageAt(p)!) }}</small></button>
              </li>
            </ul>
          </template>
        </template>
      </template>
      <template v-for="g in groups" :key="g.key">
        <div v-if="g.kind === 'tools'" class="tools">
          <TranscriptItem v-for="e in g.entries" :key="e.index" :data-msg-index="e.index" :item="e.item" :root="root" />
        </div>
        <TranscriptItem v-else :data-msg-index="g.entry.index" :item="g.entry.item" :root="root" />
      </template>
      <div v-if="busy && messages.length" class="hint working">{{ t('engage.thinking') }}</div>
    </div>

    <form class="engage-input" @submit.prevent="submit">
      <textarea ref="box" v-model="draft" rows="3" spellcheck="true" :aria-label="t('engage.input')" :placeholder="ready ? t('engage.placeholder') : t('engage.notReady')" @keydown="onKey" />
      <div class="actions">
        <button type="button" class="secondary" :disabled="busy || !messages.length" :title="t('engage.finish.title')" @click="emit('finish')">{{ t('engage.finish') }}</button>
        <button v-if="busy" type="button" class="danger" :title="t('chat.interrupt.title')" @click="emit('interrupt')">{{ t('chat.interrupt') }}</button>
        <button v-else type="submit" :disabled="!canSend" :title="t('chat.send.title')">{{ t('chat.send') }}</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.transcript :deep(.found) { animation: found-flash 1.6s ease-out; }
@keyframes found-flash { from { background: var(--bg-selected); } to { background: transparent; } }
.engage { display: flex; flex-direction: column; height: 100%; min-width: 0; background: var(--bg); }
header { padding: 10px 16px; border-bottom: 1px solid var(--border); }
.title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
h2 { margin: 0; font-size: 1.077rem; }
.sub { margin: 4px 0 0; color: var(--fg-dim); font-size: 0.923rem; }
.transcript { flex: 1; overflow: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; }
.tools { flex: none; display: flex; flex-wrap: wrap; gap: 6px; align-items: flex-start; }
.hint { color: var(--fg-dim); margin: 0; }
.starters { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.starter { width: 100%; display: flex; flex-direction: column; gap: 2px; align-items: flex-start; text-align: left; padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-hover); color: var(--fg); font: inherit; cursor: pointer; }
.starter span { color: var(--fg-dim); font-size: 0.923rem; }
.starter:hover:not(:disabled), .starter:focus-visible { border-color: var(--c-running); }
.starter:disabled { opacity: .5; cursor: default; }
.engage-input { display: flex; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); align-items: stretch; }
textarea { flex: 1; resize: none; font: inherit; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); }
textarea:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
.actions { display: flex; flex-direction: column; gap: 6px; }
button { font: inherit; padding: 7px 16px; border: 0; border-radius: 6px; background: var(--c-running); color: var(--on-accent); cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
button.danger { background: var(--c-error); }
button.starter { color: var(--fg); background: var(--bg-hover); padding: 8px 12px; border: 1px solid var(--border); }
button.secondary { background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); }
.earlier { font-size: 0.846rem; margin-top: 6px; }
.earlier-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
button.resume { padding: 2px 10px; font-size: 0.846rem; background: none; color: var(--fg-dim); border: 1px solid var(--border); border-radius: 12px; }
button.resume small { font-size: 0.769rem; opacity: .8; }
:root:is([data-theme='dark'], [data-theme='vdu']) button.resume small { opacity: .9; }
button.resume:hover { color: var(--fg); border-color: var(--c-running); }
button.icon { padding: 0 8px; font-size: 1.3rem; line-height: 1.4; background: none; color: var(--fg-dim); }
button.icon:hover { background: var(--bg-hover); color: var(--fg); }
</style>
