<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { doneWhenFor } from '../model/finish'
import type { DoneWhen } from '../model/types'
import type { TaskTypeId } from '../model/taskTypes'
import type { ChatMessage, Project, Task } from '../model/types'
import { canResend, isBusy } from '../model/taskState'
import { hasUnsavedWork, repoStates } from '../model/store'
import { platform } from '../platform'
import { terminalCommandFor } from '../model/settings'
import { displayFor } from '../model/display'
import { taskLabel } from '../model/taskLabel'
import { matchCommands, slashCommands } from '../model/slashCommands'
import { groupTranscript } from '../model/transcript'
import TranscriptItem from './transcript/TranscriptItem.vue'
import Markdown from './Markdown.vue'
import TaskTypePicker from './TaskTypePicker.vue'
import { capabilitiesOf } from '../model/harness'
import { aiFor, defaultEffortLabel, defaultModelLabel, EFFORT_CHOICES, MODEL_CHOICES } from '../model/settings'

const props = defineProps<{ project: Project; task: Task; engaged?: boolean }>()
const emit = defineEmits<{ pick: [type: TaskTypeId]; freeText: [text: string]; editFile: []; send: []; progress: []; interrupt: []; cancelQueued: [id: string]; upload: []; archive: []; engage: []; done: []; cancelDone: []; resend: []; autoFix: []; startDev: []; stopDev: []; setDevCommand: [command: string]; decide: [item: Extract<ChatMessage, { kind: 'approval' }>, mode: 'once' | 'task' | 'deny'] }>()
const draft = defineModel<string>('draft', { required: true })
const untilText = (mode: DoneWhen = 'ci') => t(`done.until.${mode}`)

const descOpen = ref(false)

// When the pane is narrow, or the model and effort dropdowns would take too much of the header (a long model name can
// do that in a pane that is not so narrow), they shrink to just their names ("Model", "Effort"); the current choice is
// then in their tooltip. The dropdowns' natural width is measured whenever they are showing in full.
const COMPACT_BELOW_PX = 520
const COMPACT_SHARE = 0.4
const head = ref<HTMLElement>()
const choices = ref<HTMLElement>()
const compact = ref(false)
let naturalChoicesWidth = 0
let headObserver: ResizeObserver | undefined
function measure() {
  if (!head.value) return
  if (!compact.value && choices.value) naturalChoicesWidth = choices.value.offsetWidth
  const narrow = head.value.clientWidth - 32 < COMPACT_BELOW_PX || naturalChoicesWidth > (head.value.clientWidth - 32) * COMPACT_SHARE
  // Changing `compact` resizes what is being observed, so apply it a frame later (avoids "ResizeObserver loop" warnings).
  requestAnimationFrame(() => { compact.value = narrow })
}
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  headObserver = new ResizeObserver(measure)
  if (head.value) headObserver.observe(head.value)
  if (choices.value) headObserver.observe(choices.value)
})
onUnmounted(() => headObserver?.disconnect())
watch(choices, (el) => { if (el) headObserver?.observe(el) }) // the dropdowns only exist once the task has a type
// A different choice can be wider or narrower: look again.
watch([() => props.task.model, () => props.task.effort, () => props.task.id], () => nextTick(measure))
const choiceLabel = (choice: string, fallback: string) => choice || fallback

// The one-time question "how do you start this project's dev server?", prefilled with the best guess.
const suggestions = computed(() => props.task.setup?.devCommands ?? [])
const devCommand = ref('')
watch([() => props.task.id, () => props.task.awaitingDevCommand], () => { devCommand.value = suggestions.value[0] ?? '' }, { immediate: true })
const showDevLog = ref(false)
watch(() => props.task.id, () => { showDevLog.value = false })
const devLive = computed(() => props.task.devServer?.status === 'starting' || props.task.devServer?.status === 'running')
const devLabel = computed(() => {
  const s = props.task.devServer
  if (!s) return 'not running'
  if (s.status === 'starting') return 'starting…'
  if (s.status === 'failed') return `failed${s.code != null && s.code >= 0 ? ` (exit ${s.code})` : ''}`
  return s.status
})

// Elapsed time of the current run, ticking once a second while the task is running.
const now = ref(Date.now())
const timer = setInterval(() => { now.value = Date.now() }, 1000)
onUnmounted(() => clearInterval(timer))
const elapsedSeconds = computed(() => {
  const start = props.task.runStartedAt
  if (props.task.status !== 'running' || !start) return 0
  return Math.max(0, Math.floor((now.value - start) / 1000))
})
const showProgress = computed(() => props.task.checkout?.state === 'ready' && elapsedSeconds.value >= 15)
const elapsed = computed(() => {
  if (props.task.status !== 'running' || !props.task.runStartedAt) return ''
  const s = elapsedSeconds.value
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
})
const groups = computed(() => groupTranscript(props.task.messages))
const root = computed(() => (props.task.checkout?.state === 'ready' ? props.task.checkout.path : undefined))

const transcript = ref<HTMLElement>()
const box = ref<HTMLTextAreaElement>()

const canUpload = () => !!props.task.type && props.task.checkout?.state === 'ready' && !isBusy(props.task) && hasUnsavedWork(props.task)
/** Nothing for Contribute to send: the checkout is known to hold no unsaved work and no diff against upstream. */
const nothingToContribute = computed(() => {
  const r = repoStates.value[props.task.id]
  return !!props.task.type && props.task.checkout?.state === 'ready' && !isBusy(props.task) && !!r && !hasUnsavedWork(props.task) && !r.added && !r.removed
})
const progressPending = computed(() => props.task.messages.some((m) => m.kind === 'note' && m.pending))
const canEngage = () => !!props.task.type && props.task.checkout?.state === 'ready'
const canSend = () => !!props.task.type && props.task.checkout?.state === 'ready' && !!draft.value.trim()

// On a task with no type yet the first keystroke turns it into a free text task.
function onInput() { if (!props.task.type && draft.value) emit('freeText', draft.value) }
function submit() { if (canSend()) emit('send') }
// "/" command completion: offered while the whole draft is a "/word"; Esc hides it until the draft changes.
const picked = ref(0)
const dismissedFor = ref<string | null>(null)
const completions = computed(() => dismissedFor.value === draft.value ? [] : matchCommands(slashCommands.value, draft.value))
watch(draft, () => { picked.value = 0 })
function complete(name: string) {
  draft.value = `/${name} `
  nextTick(() => box.value?.setSelectionRange(draft.value.length, draft.value.length))
}
function onKey(e: KeyboardEvent) {
  if (completions.value.length && !e.isComposing) {
    const n = completions.value.length
    if (e.key === 'ArrowDown') { e.preventDefault(); picked.value = (picked.value + 1) % n; return }
    if (e.key === 'ArrowUp') { e.preventDefault(); picked.value = (picked.value + n - 1) % n; return }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && completions.value[picked.value].name !== draft.value.slice(1))) {
      e.preventDefault(); complete(completions.value[picked.value].name); return
    }
    if (e.key === 'Escape') { e.preventDefault(); dismissedFor.value = draft.value; return }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit() }
}

// Follow new output only if the reader was already at the very bottom; if they have scrolled up to read
// something, leave them where they are. The tolerance only absorbs sub-pixel rounding of scroll positions.
const AT_BOTTOM_TOLERANCE_PX = 2
function atBottom(): boolean {
  const el = transcript.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_TOLERANCE_PX
}
async function scrollToBottom() {
  await nextTick()
  transcript.value?.scrollTo({ top: transcript.value.scrollHeight })
}

// This watcher runs before Vue re-renders (the default 'pre' flush), so atBottom() still describes the page as the
// reader left it, before the new item made it taller.
watch(() => props.task.messages.length, async () => {
  const wasAtBottom = atBottom()
  // Sending a prompt is the reader's own action, so jump to it even if they had scrolled up.
  const justSent = props.task.messages[props.task.messages.length - 1]?.kind === 'user'
  if (wasAtBottom || justSent) await scrollToBottom()
})

// Where the reader had scrolled to in each task they have left, so coming back puts them in the same place. A task
// left at the bottom is not stored as a position: it goes back to the bottom, which by then may be further down.
const savedScroll = new Map<string, number>()

// Focus the prompt box (cursor after any prefilled text) when switching to this task.
// This runs before the re-render (default 'pre' flush), so the transcript still shows the task being left.
watch(() => props.task.id, async (id, previousId) => {
  descOpen.value = false
  if (previousId && transcript.value) {
    if (atBottom()) savedScroll.delete(previousId)
    else savedScroll.set(previousId, transcript.value.scrollTop)
  }
  const saved = savedScroll.get(id)
  if (saved === undefined) await scrollToBottom() // a task not seen before: start at its latest output
  else {
    await nextTick()
    transcript.value?.scrollTo({ top: saved })
  }
  // Keep focus in the task list when the switch came from clicking/arrowing there, so the keyboard keeps working.
  if (document.activeElement?.closest('.side-list')) return
  box.value?.focus()
  box.value?.setSelectionRange(draft.value.length, draft.value.length)
}, { immediate: true })

const copied = ref(false)
async function copyPath(path: string) {
  await navigator.clipboard.writeText(path)
  copied.value = true
  setTimeout(() => { copied.value = false }, 1500)
}

/** What the dropdowns show: the task's own choice, else its project's (or the central) default. */
const modelValue = computed({ get: () => props.task.model ?? aiFor(props.project).model, set: (v: string) => { props.task.model = v } })
const effortValue = computed({ get: () => props.task.effort ?? aiFor(props.project).effort, set: (v: string) => { props.task.effort = v } })

const toolError = ref('')
async function runTool(action: () => Promise<void>) {
  toolError.value = ''
  try { await action() } catch (e) {
    toolError.value = (e as Error).message
    setTimeout(() => { toolError.value = '' }, 6000)
  }
}
const viewFolder = (path: string) => runTool(() => platform.openFolder(path))
const openTerminal = (path: string) => runTool(() => platform.openTerminal(path, terminalCommandFor(props.project)))

const diff = computed(() => {
  const r = repoStates.value[props.task.id]
  return r && r.added !== undefined && r.removed !== undefined ? { added: r.added, removed: r.removed } : null
})
</script>

<template>
  <div class="chat">
    <header ref="head">
      <div class="title-row">
        <h2 :title="task.name">{{ project.name }} / {{ taskLabel(task) }}</h2>
        <span v-if="diff" class="diffstat" data-testid="diffstat" :title="`Lines changed as a pull request against the upstream main branch would show them (committed and uncommitted): ${diff.added} added, ${diff.removed} removed. New files only count once git-added`"><span class="add">+{{ diff.added }}</span> <span class="del">-{{ diff.removed }}</span></span>
        <span v-if="capabilitiesOf(task).effort" ref="choices" class="agent-choice">
          <span class="sel" :class="{ compact }" data-face="Model">
            <select v-model="modelValue" data-testid="model-select" aria-label="AI model" :title="`AI model this task uses for its next prompt${compact ? ` (now: ${choiceLabel(modelValue, defaultModelLabel())})` : ''}`">
              <option value="">Model: {{ defaultModelLabel() }}</option>
              <option v-for="m in MODEL_CHOICES" :key="m" :value="m">Model: {{ m }}</option>
            </select>
          </span>
          <span class="sel" :class="{ compact }" data-face="Effort">
            <select v-model="effortValue" data-testid="effort-select" aria-label="Effort level" :title="`Effort level this task uses for its next prompt${compact ? ` (now: ${choiceLabel(effortValue, defaultEffortLabel())})` : ''}`">
              <option value="">Effort: {{ defaultEffortLabel() }}</option>
              <option v-for="e in EFFORT_CHOICES" :key="e" :value="e">Effort: {{ e }}</option>
            </select>
          </span>
        </span>
      </div>
      <p v-if="task.description" class="desc" :class="{ clamped: !descOpen }" :title="descOpen ? '' : 'Click to expand'" @click="descOpen = !descOpen">{{ task.description }}</p>
      <div class="meta">
        <template v-if="!task.type">{{ project.gitUrl }}</template>
        <template v-else-if="task.archived">(archived) ·</template>
        <template v-if="!task.type" />
        <template v-else-if="task.checkout?.state === 'ready'">
          <button type="button" class="dev-btn" data-testid="copy-path" :title="task.checkout.path" @click="copyPath(task.checkout.path)">{{ copied ? 'Copied' : 'Copy path' }}</button>
          <button type="button" class="dev-btn" data-testid="view-folder" title="Show this folder in the system file manager" @click="viewFolder(task.checkout.path)">View folder</button>
          <button type="button" class="dev-btn" data-testid="open-terminal" title="Open a terminal in this folder" @click="openTerminal(task.checkout.path)">Open terminal</button>
          <span v-if="toolError" class="tool-error" role="alert" data-testid="tool-error">{{ toolError }}</span>
          <template v-if="task.devPort"> · dev server <a class="port" :href="`http://localhost:${task.devPort}/`" target="_blank" rel="noopener noreferrer" :title="`Open http://localhost:${task.devPort}/ in a new tab. This is the task's own dev-server port, unique across all projects and tasks`"><code>:{{ task.devPort }}</code></a>
            <span class="dev-status" :class="task.devServer?.status ?? 'none'" data-testid="dev-status">{{ devLabel }}</span>
            <button v-if="devLive" type="button" class="dev-btn" @click="emit('stopDev')">Stop</button>
            <button v-else-if="!task.awaitingDevCommand && !task.archived" type="button" class="dev-btn" @click="emit('startDev')">Start</button>
            <button v-if="task.devServer?.log.length" type="button" class="dev-btn" data-testid="dev-log-toggle" :aria-expanded="showDevLog" @click="showDevLog = !showDevLog">{{ showDevLog ? 'Hide log' : 'Show log' }}</button>
          </template>
        </template>
        <template v-else-if="task.checkout?.state === 'cloning'">cloning (~{{ task.checkout.percent }}%)</template>
        <template v-else-if="task.checkout?.state === 'setup'">installing dependencies…</template>
        <template v-else-if="task.checkout?.state === 'error'">clone failed</template>
        <template v-else-if="task.checkout?.state === 'removed'">working copy deleted</template>
        <template v-else>no checkout</template>
      </div>
      <div v-if="task.setup?.error || task.setup?.portError" class="setup-warning" role="alert">
        <template v-if="task.setup.error">⚠ {{ task.setup.command ? 'Installing dependencies failed' : 'Setting up failed' }}: {{ task.setup.error }}</template>
        <template v-if="task.setup.portError"> ⚠ No dev-server port assigned: {{ task.setup.portError }}</template>
        <span class="dim"> The task still works; the agent can retry the install.</span>
      </div>
      <form v-if="task.awaitingDevCommand && task.checkout?.state === 'ready'" class="dev-ask" @submit.prevent="devCommand.trim() && emit('setDevCommand', devCommand)">
        <label>
          How do you start {{ project.name }}'s dev server?
          <input v-model="devCommand" type="text" spellcheck="false" autocomplete="off" aria-label="Dev server command" placeholder="npm run dev" />
        </label>
        <div v-if="suggestions.length > 1" class="chips">
          <button v-for="c in suggestions" :key="c" type="button" class="chip" @click="devCommand = c">{{ c }}</button>
        </div>
        <div class="dev-ask-buttons">
          <button type="submit" :disabled="!devCommand.trim()">Start dev server</button>
          <button type="button" class="secondary" @click="emit('setDevCommand', '')">Don't start one</button>
        </div>
        <span class="dim">It runs in each task's checkout on that task's own port, and is remembered for every task in this project. Change it later with Edit project.</span>
      </form>
      <pre v-if="showDevLog && task.devServer?.log.length" class="dev-log-pre" data-testid="dev-log">{{ task.devServer.log.join('\n') }}</pre>
    </header>

    <div ref="transcript" class="transcript">
      <TaskTypePicker v-if="!task.type" @pick="emit('pick', $event)" @edit-file="emit('editFile')" />
      <p v-else-if="task.checkout?.state === 'error'" class="msg error">{{ task.checkout.error }}</p>
      <div v-else-if="task.checkout?.state === 'cloning'" class="clone">
        <div class="hint">Preparing a checkout — you can edit your prompt now, and Enter unlocks when it's done.</div>
        <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="task.checkout.percent"
             :aria-label="`Estimated clone progress ${task.checkout.percent}%`">
          <div class="fill" :style="{ width: task.checkout.percent + '%' }" />
          <span>~{{ task.checkout.percent }}%</span>
        </div>
        <pre class="log">{{ task.checkout.log.join('\n') }}</pre>
      </div>
      <div v-else-if="task.checkout?.state === 'setup'" class="clone">
        <div class="hint">Installing the project's dependencies — you can edit your prompt now, and Enter unlocks when it's done.</div>
        <pre class="log">{{ task.checkout.log.slice(-40).join('\n') || 'Starting…' }}</pre>
      </div>
      <p v-else-if="!task.messages.length" class="hint">Edit the prompt below and press Enter to start.</p>
      <template v-for="g in groups" :key="g.key">
        <div v-if="g.kind === 'tools'" class="tools">
          <TranscriptItem v-for="e in g.entries" :key="e.index" :item="e.item" :root="root" @decide="(i, m) => emit('decide', i, m)" />
        </div>
        <TranscriptItem v-else :item="g.entry.item" :root="root" @decide="(i, m) => emit('decide', i, m)" />
      </template>
      <div v-if="isBusy(task) && task.checkout?.state === 'ready' && task.messages.length" class="hint working"><template v-if="task.status === 'running'">Working…<template v-if="elapsed"> {{ elapsed }}</template></template><template v-else>Waiting for you…</template>
        <button type="button" class="interrupt-btn" data-testid="interrupt" :title="t('chat.interrupt.title')" @click="emit('interrupt')">{{ t('chat.interrupt') }}</button>
        <button v-if="showProgress" type="button" class="secondary progress-btn" :disabled="progressPending" :title="t('chat.progress.title')" @click="emit('progress')">{{ t('chat.progress') }}</button>
      </div>
      <div v-for="q in task.queued" :key="q.id" class="queued" data-testid="queued-message">
        <div class="plain queued-bubble">{{ q.text }}</div>
        <button type="button" class="queued-cancel" :title="t('chat.queued.cancel')" :aria-label="t('chat.queued.cancel')" @click="emit('cancelQueued', q.id)">×</button>
      </div>
      <button v-if="canResend(task)" type="button" class="resend" @click="emit('resend')">Resend last prompt</button>
    </div>

    <div v-if="task.finish" class="finish-overlay" role="status">
      <div class="finish-card">
        <strong>{{ t('chat.done.willArchive', { until: untilText(task.finish.mode) }) }}</strong>
        <p v-if="task.finish.note">{{ task.finish.note }}<template v-if="task.finish.pendingRuns?.length"> (<template v-for="(r, i) in task.finish.pendingRuns" :key="i"><template v-if="i">, </template><a v-if="r.url" :href="r.url" target="_blank" rel="noopener noreferrer">{{ r.name }}</a><template v-else>{{ r.name }}</template></template>)</template></p>
        <button type="button" @click="emit('cancelDone')">Cancel</button>
      </div>
    </div>
    <div v-if="task.finishError" class="finish failed" role="alert"><a v-if="task.finishErrorUrl" :href="task.finishErrorUrl" target="_blank" rel="noopener noreferrer" title="Open the failed CI run in a new window">{{ task.finishError }}</a><template v-else>{{ task.finishError }}</template><button v-if="task.finishCiFailed" type="button" class="auto-fix" :disabled="task.checkout?.state !== 'ready'" :title="t('chat.autoFix.title')" @click="emit('autoFix')">{{ t('chat.autoFix') }}</button></div>

    <form class="input" @submit.prevent="submit">
      <ul v-if="completions.length" class="completions" role="listbox" data-testid="slash-completions">
        <li v-for="(c, i) in completions" :key="c.name" role="option" :aria-selected="i === picked" :class="{ picked: i === picked }" @mousedown.prevent="complete(c.name)">
          <code>/{{ c.name }}</code><span v-if="c.description" class="cmd-desc">{{ c.description }}</span>
        </li>
      </ul>
      <textarea ref="box" v-model="draft" rows="4" spellcheck="true" @keydown="onKey" @input="onInput"
        :placeholder="!task.type ? 'Describe what you want done' : task.checkout?.state === 'ready' ? 'Prompt (Enter to send, Shift+Enter for newline)' : 'Prompt (available once the checkout finishes)'" />
      <div class="actions">
        <button type="button" class="secondary" :disabled="!canEngage()" :aria-pressed="engaged" :title="t('chat.engage.title')" @click="emit('engage')">{{ t('chat.engage') }}</button>
        <button v-if="task.uploaded" type="button" :disabled="task.checkout?.state !== 'ready' || !!task.finish" :title="task.finish ? t('chat.done.waiting', { until: untilText(task.finish.mode) }) : t('chat.done.title', { until: untilText(doneWhenFor(project)) })" @click="emit('done')">{{ t('chat.done') }}</button>
        <button v-else-if="nothingToContribute" type="button" :title="t('chat.archive.title')" @click="emit('archive')">{{ t('chat.archive') }}</button>
        <button v-else type="button" :disabled="!canUpload()" :title="hasUnsavedWork(task) ? t('chat.upload.title') : t('chat.upload.nothing')" @click="emit('upload')">{{ t('chat.upload') }}</button>
        <button type="submit" :disabled="!canSend()" :title="isBusy(task) ? t('chat.queue.title') : t('chat.send.title')">{{ t('chat.send') }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.chat { display: flex; flex-direction: column; height: 100%; position: relative; }
.finish-overlay { position: absolute; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--bg, #000) 65%, transparent); backdrop-filter: blur(1px); }
.finish-card { display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 420px; padding: 24px 32px; text-align: center; border: 1px solid var(--border); border-radius: 8px; background: var(--bg, #fff); box-shadow: 0 8px 32px rgba(0,0,0,.35); }
.finish-card strong { font-size: 1.3rem; }
.finish-card p { margin: 0; color: var(--fg-dim); overflow-wrap: anywhere; }
.title-row { display: flex; align-items: baseline; gap: 12px; }
.title-row h2 { min-width: 0; }
.agent-choice { margin-left: auto; display: flex; gap: 6px; flex: none; }
.sel { position: relative; display: inline-flex; }
.sel.compact select { width: 5.4rem; color: transparent; }
.sel.compact select option { color: var(--fg); background: var(--bg); }
.sel.compact::after { content: attr(data-face); position: absolute; left: 7px; top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--fg); font-size: 0.923rem; }
.agent-choice select { font: inherit; font-size: 0.923rem; padding: 2px 4px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.diffstat { font-family: ui-monospace, monospace; font-size: 13px; white-space: nowrap; }
.diffstat .add { color: #2da44e; }
.diffstat .del { color: #cf222e; }
header { padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 1.077rem; }
.desc { margin: 4px 0 0; color: var(--fg); cursor: pointer; white-space: pre-wrap; overflow-wrap: anywhere; }
.desc.clamped { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.completions { position: absolute; left: 0; right: 0; bottom: 100%; margin: 0 0 4px; padding: 4px; list-style: none; max-height: 240px; overflow-y: auto; z-index: 10; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); box-shadow: 0 4px 16px rgba(0,0,0,.25); }
.completions li { display: grid; grid-template-columns: minmax(8rem, max-content) 1fr; gap: 16px; align-items: baseline; padding: 4px 8px; border-radius: 4px; cursor: pointer; }
.completions li.picked { background: color-mix(in srgb, var(--c-running) 18%, transparent); }
.completions code { white-space: nowrap; }
.cmd-desc { min-width: 0; color: var(--fg-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.resend { align-self: flex-start; margin: 4px 0; }
.meta { color: var(--fg-dim); font-size: 0.923rem; margin-top: 2px; }
code { font-size: 0.846rem; }
.transcript { flex: 1; overflow: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; }
.tools { flex: none; display: flex; flex-wrap: wrap; gap: 6px; align-items: flex-start; }
.port { color: var(--c-running); text-decoration: none; }
.port:hover { text-decoration: underline; }
.setup-warning { margin-top: 6px; padding: 6px 10px; border: 1px solid var(--c-await); border-radius: 6px; background: color-mix(in srgb, var(--c-await) 12%, transparent); font-size: 0.923rem; overflow-wrap: anywhere; }
.setup-warning .dim, .dev-ask .dim { color: var(--fg-dim); }
.dev-status { margin-left: 4px; }
.dev-status.running { color: var(--c-done); }
.dev-status.failed { color: var(--c-error); }
.tool-error { margin-left: 6px; color: var(--danger, #c0392b); }
.dev-btn { margin-left: 4px; padding: 0 8px; font-size: 0.846rem; background: var(--bg); color: var(--fg); border: 1px solid var(--border); }
.dev-ask { margin-top: 6px; padding: 8px 10px; border: 1px solid var(--c-running); border-radius: 6px; display: flex; flex-direction: column; gap: 6px; font-size: 0.923rem; }
.dev-ask label { display: flex; flex-direction: column; gap: 4px; }
.dev-ask input { font: 0.923rem ui-monospace, monospace; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.chips, .dev-ask-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { padding: 1px 8px; font: 0.846rem ui-monospace, monospace; background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); border-radius: 10px; }
.dev-ask button.secondary { background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); }
.dev-log-pre { margin: 6px 0 0; padding: 6px 8px; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 0.846rem ui-monospace, monospace; background: var(--bg-hover); border: 1px solid var(--border); border-radius: 6px; color: var(--fg); }
.msg.error { color: var(--c-error); }
.clone { display: flex; flex-direction: column; gap: 8px; }
.bar { position: relative; height: 18px; border: 1px solid var(--border); border-radius: 9px; background: var(--bg-hover); overflow: hidden; }
.fill { height: 100%; background: var(--c-running); opacity: .35; transition: width .25s ease-out; }
.bar span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 0.846rem; font-variant-numeric: tabular-nums; }
.log { margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-hover); font: 0.923rem ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.hint { color: var(--fg-dim); margin: 0; }
.working { display: flex; align-items: center; gap: 8px; }
.progress-btn, .interrupt-btn { padding: 0 8px; font-size: 0.846rem; }
.interrupt-btn { background: #f4b6c8; color: #6b1230; }
.queued { position: relative; align-self: flex-end; max-width: 80%; opacity: .55; }
.queued-bubble { background: var(--bg-selected); padding: 8px 28px 8px 12px; border-radius: 10px; }
.queued-cancel { position: absolute; top: 3px; right: 5px; width: 18px; height: 18px; padding: 0; border-radius: 9px; line-height: 16px; font-size: 14px; background: transparent; color: var(--fg); }
.queued-cancel:hover { background: var(--bg-hover); }
.input { position: relative; display: flex; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); align-items: flex-end; }
.finish { display: flex; gap: 8px; align-items: baseline; padding: 6px 16px; border-top: 1px solid var(--border); font-size: 0.923rem; background: color-mix(in srgb, var(--c-await) 12%, transparent); }
.finish.failed { background: color-mix(in srgb, var(--c-error) 12%, transparent); }
.finish .auto-fix { padding: 1px 8px; font-size: 0.846rem; }
.finish .link { border: 0; background: none; padding: 0; color: var(--c-running); cursor: pointer; text-decoration: underline; }
button.secondary { background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); }
.actions { display: flex; flex-direction: column; gap: 6px; }
textarea { flex: 1; resize: none; font: inherit; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); }
textarea:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
button { font: inherit; padding: 7px 16px; border: 0; border-radius: 6px; background: var(--c-running); color: #fff; cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
</style>
