<script setup lang="ts">
import ExternalLinkIcon from './ExternalLinkIcon.vue'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { doneWhenFor } from '../model/finish'
import type { DoneWhen } from '../model/types'
import type { TaskTypeId } from '../model/taskTypes'
import type { ChatMessage, Project, Task } from '../model/types'
import { canResend, isBusy, queueHeld } from '../model/taskState'
import { attachFile, hasUnsavedWork, jumpTo, removeAttachment, repoStates, retryClone } from '../model/store'
import { platform } from '../platform'
import { gitTargetFor, terminalCommandFor } from '../model/settings'
import { displayFor } from '../model/display'
import { taskLabel } from '../model/taskLabel'
import { matchCommands, slashCommands } from '../model/slashCommands'
import { groupTranscript } from '../model/transcript'
import TranscriptItem from './transcript/TranscriptItem.vue'
import Markdown from './Markdown.vue'
import ContextMenu, { type MenuItem } from './ContextMenu.vue'
import TaskTypePicker from './TaskTypePicker.vue'
import ReviewDraft from './ReviewDraft.vue'
import DiffDialog from './DiffDialog.vue'
import type { HarnessId } from '../../electron/agentEvents'
import { effortChoices, loadAgentModels, modelChoices } from '../model/agentModels'
import { capabilitiesOf, harnessLabel, harnessOf, HARNESS_IDS } from '../model/harness'
import { aiForTask, defaultEffortLabel, defaultModelLabel } from '../model/settings'

const props = defineProps<{ project: Project; task: Task; engaged?: boolean }>()
const emit = defineEmits<{ pick: [type: TaskTypeId]; freeText: [text: string]; emptied: []; editFile: []; send: []; progress: []; interrupt: []; cancelQueued: [id: string]; forceSend: [id: string]; releaseQueue: []; upload: []; archive: []; engage: []; done: []; cancelDone: []; resend: []; autoFix: []; startDev: []; stopDev: []; setDevCommand: [command: string]; run: []; stopRun: []; setRunCommand: [command: string]; decide: [item: Extract<ChatMessage, { kind: 'approval' }>, mode: 'once' | 'task' | 'deny' | { answers: Record<string, string> }] }>()
const lfsFailed = computed(() => props.task.checkout?.state === 'error' && /git[- ]lfs|smudge filter lfs/i.test(props.task.checkout.error))
const agentLabel = computed(() => harnessLabel(harnessOf(props.task)))
const draft = defineModel<string>('draft', { required: true })
const untilText = (mode: DoneWhen = 'ci') => t(`done.until.${mode}`)

const descOpen = ref(false)

// The one-time question "how do you start this project's dev server?", prefilled with the best guess.
const suggestions = computed(() => props.task.setup?.devCommands ?? [])
const devCommand = ref('')
watch([() => props.task.id, () => props.task.awaitingDevCommand], () => { devCommand.value = suggestions.value[0] ?? '' }, { immediate: true })
const showDevLog = ref(false)
watch(() => props.task.id, () => { showDevLog.value = false })

// The Run button (for projects that are not only a web app): asks once how to run the project, then runs it on demand.
const runSuggestions = computed(() => props.task.setup?.runCommands ?? [])
const runCommandText = ref('')
watch([() => props.task.id, () => props.task.awaitingRunCommand], () => { runCommandText.value = props.project.runCommand ?? runSuggestions.value[0] ?? '' }, { immediate: true })
const showRunLog = ref(false)
watch(() => props.task.id, () => { showRunLog.value = false })
// Output is shown as it arrives, from the moment Run is pressed.
watch(() => props.task.run?.status, (s) => { if (s === 'running') showRunLog.value = true })
const showRun = computed(() => !!props.project.runCommand || !props.task.devPort)
const runLive = computed(() => props.task.run?.status === 'running')
const runLabel = computed(() => {
  const r = props.task.run
  if (!r) return ''
  if (r.status === 'running') return t('chat.run.running')
  if (r.status === 'failed') return r.code != null && r.code >= 0 ? t('chat.run.failedExit', { code: r.code }) : t('chat.run.failed')
  return t('chat.run.finished')
})
const devLive = computed(() => props.task.devServer?.status === 'starting' || props.task.devServer?.status === 'running')
const devLabel = computed(() => {
  const s = props.task.devServer
  if (!s) return t('chat.dev.notRunning')
  if (s.status === 'starting') return t('chat.dev.starting')
  if (s.status === 'failed') return s.code != null && s.code >= 0 ? t('chat.dev.failedExit', { code: s.code }) : t('chat.dev.failed')
  return s.status === 'running' ? t('chat.dev.running') : t('chat.dev.stopped')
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
const canSend = () => !!props.task.type && props.task.checkout?.state === 'ready' && (!!draft.value.trim() || !!props.task.attachments?.length)

// Files pasted into the box (a screenshot, say) or dropped on it are saved in the checkout and listed in the prompt.
const dragging = ref(false)
async function attachAll(files: File[]) {
  for (const f of files) await attachFile(props.task, f)
}
function onPaste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])]
  if (!files.length || props.task.checkout?.state !== 'ready') return // plain text pastes as usual
  e.preventDefault()
  void attachAll(files)
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const files = [...(e.dataTransfer?.files ?? [])]
  if (!files.length || props.task.checkout?.state !== 'ready') return
  e.preventDefault()
  void attachAll(files)
}
function onDragOver(e: DragEvent) {
  if (e.dataTransfer?.types.includes('Files') && props.task.checkout?.state === 'ready') { e.preventDefault(); dragging.value = true }
}

// On a task with no type yet the first keystroke turns it into a free text task, and emptying the box again is reported
// so that an unsent task can offer the type choices once more. The text is read from the box itself:
// `draft` only catches up when the parent re-renders, and passing on its old value would undo the latest keypress.
function onInput(e: Event) {
  const { value } = e.target as HTMLTextAreaElement
  if (!value) emit('emptied')
  else if (!props.task.type) emit('freeText', value)
}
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
const placeholder = computed(() => {
  if (!props.task.type) return t('chat.ph.none')
  if (props.task.checkout?.state !== 'ready') return t('chat.ph.wait')
  const { suggestion } = props.task
  return suggestion ? `${t('chat.ph.ready')}\n${t('chat.ph.suggestion', { suggestion })}` : t('chat.ph.ready')
})
/** Ctrl+Space in an empty box fills in the suggested prompt, to edit or send. Typed text is never overwritten. */
function useSuggestion() {
  const { suggestion } = props.task
  if (!suggestion || draft.value || props.task.checkout?.state !== 'ready') return
  draft.value = suggestion
  nextTick(() => box.value?.setSelectionRange(suggestion.length, suggestion.length))
}
function onKey(e: KeyboardEvent) {
  if (e.code === 'Space' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing) { e.preventDefault(); useSuggestion(); return }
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
// A message sent while the agent is busy only joins the queue, but it is just as much the reader's own action.
// Watching the id too keeps a switch to a task with a longer queue from counting as a send.
watch([() => props.task.id, () => props.task.queued?.length ?? 0], async ([id, count], [previousId, previousCount]) => {
  if (id === previousId && count > previousCount) await scrollToBottom()
})

// Where the reader had scrolled to in each task they have left, so coming back puts them in the same place. A task
// left at the bottom is not stored as a position: it goes back to the bottom, which by then may be further down.
const savedScroll = new Map<string, number>()

// Project search asks for a message to be shown. This waits until the task switch above has placed the transcript
// (it scrolls after a tick), then centres the message and flashes it.
watch([jumpTo, () => props.task.id], () => {
  const j = jumpTo.value
  if (!j || j.pane || j.taskId !== props.task.id) return
  setTimeout(() => {
    const el = transcript.value?.querySelector<HTMLElement>(`[data-msg-index="${j.index}"]`)
    if (jumpTo.value === j) jumpTo.value = null
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    el.classList.add('found')
    setTimeout(() => el.classList.remove('found'), 1600)
  }, 0)
}, { immediate: true })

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
const modelValue = computed({ get: () => aiForTask(props.task, props.project).model, set: (v: string) => { props.task.model = v } })
/** The coding agent: chosen per task until the first message is sent, then fixed (a session cannot move between agents). New tasks start with the project's (or central) setting. */
const agentValue = computed({ get: () => harnessOf(props.task), set: (v: HarnessId) => {
  props.task.harness = v === 'claude' ? undefined : v
  props.task.model = props.task.effort = undefined // the last agent's choices mean nothing to this one
} })
watch(agentValue, (h) => { void loadAgentModels(h) }, { immediate: true })
const models = computed(() => modelChoices(agentValue.value, modelValue.value))
const efforts = computed(() => effortChoices(agentValue.value, modelValue.value, effortValue.value))
const agentLocked = computed(() => props.task.sessionStarted || props.task.messages.some((m) => m.kind === 'user'))
// Only a model/effort choice that differs from what the running request was started with waits for the next one
const choicePending = computed(() => isBusy(props.task) && props.task.runModel !== undefined && (modelValue.value !== props.task.runModel || effortValue.value !== props.task.runEffort))
const effortValue = computed({ get: () => aiForTask(props.task, props.project).effort, set: (v: string) => { props.task.effort = v } })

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

const diffOpen = ref(false)
// The agent asked to show the diff (its `show_diff` tool).
watch(() => props.task.diffRequests, (n, was) => { if (n && n !== was) diffOpen.value = true })
const diff = computed(() => {
  const r = repoStates.value[props.task.id]
  return r && r.added !== undefined && r.removed !== undefined ? { added: r.added, removed: r.removed } : null
})

const copyMenu = ref<{ x: number; y: number; items: MenuItem[] }>()
function onTranscriptMenu(e: MouseEvent) {
  const text = window.getSelection()?.toString() ?? ''
  if (!text.trim()) return // nothing selected: leave the default behaviour alone
  e.preventDefault()
  copyMenu.value = { x: e.clientX, y: e.clientY, items: [{ label: t('menu.copy'), onSelect: () => { void navigator.clipboard?.writeText(text).catch(() => {}) } }] }
}
</script>

<template>
  <div class="chat">
    <header>
      <div class="head-main">
      <div class="title-row">
        <h2 :title="task.name">{{ project.name }} / {{ taskLabel(task) }}</h2>
        <button v-if="diff" type="button" class="diffstat" data-testid="diffstat" :title="t('chat.diff.title', { added: diff.added, removed: diff.removed })" :aria-label="`+${diff.added} -${diff.removed}: ${t('diffview.open')}`" aria-haspopup="dialog" @click="diffOpen = true"><span class="add" aria-hidden="true">+{{ diff.added }}</span> <span class="del" aria-hidden="true">-{{ diff.removed }}</span></button>
      </div>
      <p v-if="task.description" class="desc" :class="{ clamped: !descOpen }" :title="descOpen ? '' : t('chat.desc.expand')" role="button" tabindex="0" :aria-expanded="descOpen" :aria-label="`${t('chat.descToggle')}: ${task.description}`" @click="descOpen = !descOpen" @keydown.enter.prevent="descOpen = !descOpen" @keydown.space.prevent="descOpen = !descOpen">{{ task.description }}</p>
      <div class="meta">
        <template v-if="task.archived">{{ t('chat.meta.archived') }}</template>
        <template v-if="task.checkout?.state === 'ready'">
          <button type="button" class="dev-btn" data-testid="copy-path" :title="task.checkout.path" @click="copyPath(task.checkout.path)">{{ copied ? t('chat.copied') : t('chat.copyPath') }}</button>
          <button type="button" class="dev-btn" data-testid="view-folder" :title="t('chat.viewFolder.title')" @click="viewFolder(task.checkout.path)">{{ t('chat.viewFolder') }}</button>
          <button type="button" class="dev-btn" data-testid="open-terminal" :title="t('chat.openTerminal.title')" @click="openTerminal(task.checkout.path)">{{ t('chat.openTerminal') }}</button>
          <span v-if="task.checkout.installing" data-testid="installing">{{ t('chat.co.setup') }}</span>
          <span v-if="toolError" class="tool-error" role="alert" data-testid="tool-error">{{ toolError }}</span>
          <template v-if="task.devPort">{{ t('chat.devServer') }}<a class="port" :href="`http://localhost:${task.devPort}/`" target="_blank" rel="noopener noreferrer" :title="t('chat.port.title', { port: task.devPort })"><code>:{{ task.devPort }}</code><ExternalLinkIcon class="external" /></a>
            <span class="dev-status" :class="task.devServer?.status ?? 'none'" data-testid="dev-status">{{ devLabel }}</span>
            <button v-if="devLive" type="button" class="dev-btn" @click="emit('stopDev')">{{ t('chat.dev.stop') }}</button>
            <button v-else-if="!task.awaitingDevCommand && !task.archived" type="button" class="dev-btn" @click="emit('startDev')">{{ t('chat.dev.start') }}</button>
            <button v-if="task.devServer?.log.length" type="button" class="dev-btn" data-testid="dev-log-toggle" :aria-expanded="showDevLog" @click="showDevLog = !showDevLog">{{ showDevLog ? t('chat.dev.hideLog') : t('chat.dev.showLog') }}</button>
          </template>
          <template v-if="showRun && !task.archived">
            · {{ t('chat.run') }}
            <span v-if="task.run" class="dev-status" :class="task.run.status" data-testid="run-status">{{ runLabel }}</span>
            <button v-if="runLive" type="button" class="dev-btn" data-testid="run-stop" @click="emit('stopRun')">{{ t('chat.run.stop') }}</button>
            <button v-else type="button" class="dev-btn" data-testid="run-button" :title="project.runCommand ? t('chat.run.title', { command: project.runCommand }) : t('chat.run.askTitle')" @click="emit('run')">{{ task.run ? t('chat.run.again') : t('chat.run.start') }}</button>
            <button v-if="task.run?.log.length" type="button" class="dev-btn" data-testid="run-log-toggle" :aria-expanded="showRunLog" @click="showRunLog = !showRunLog">{{ showRunLog ? t('chat.dev.hideLog') : t('chat.dev.showLog') }}</button>
          </template>
        </template>
        <template v-else-if="task.checkout?.state === 'cloning'">{{ t('chat.co.cloning', { n: task.checkout.percent }) }}</template>
        <template v-else-if="task.checkout?.state === 'setup'">{{ t('chat.co.setup') }}</template>
        <template v-else-if="task.checkout?.state === 'error'">{{ t('chat.co.error') }}</template>
        <template v-else-if="task.checkout?.state === 'removed'">{{ t('chat.co.removed') }}</template>
        <template v-else>{{ t('chat.co.none') }}</template>
      </div>
      <div v-if="task.setup?.error || task.setup?.portError" class="setup-warning" role="alert">
        <template v-if="task.setup.error">{{ t(task.setup.command ? 'chat.setup.installFailed' : 'chat.setup.failed', { error: task.setup.error }) }}</template>
        <template v-if="task.setup.portError">{{ t('chat.setup.port', { error: task.setup.portError }) }}</template>
        <span class="dim">{{ t('chat.setup.retry') }}</span>
      </div>
      <form v-if="task.awaitingDevCommand && task.checkout?.state === 'ready'" class="dev-ask" @submit.prevent="devCommand.trim() && emit('setDevCommand', devCommand)">
        <label>
          {{ t('chat.devAsk', { project: project.name }) }}
          <input v-model="devCommand" type="text" spellcheck="false" autocomplete="off" :aria-label="t('chat.devAsk.aria')" placeholder="npm run dev" />
        </label>
        <div v-if="suggestions.length > 1" class="chips">
          <button v-for="c in suggestions" :key="c" type="button" class="chip" @click="devCommand = c">{{ c }}</button>
        </div>
        <div class="dev-ask-buttons">
          <button type="submit" :disabled="!devCommand.trim()">{{ t('chat.devAsk.start') }}</button>
          <button type="button" class="secondary" @click="emit('setDevCommand', '')">{{ t('chat.devAsk.no') }}</button>
        </div>
        <span class="dim">{{ t('chat.devAsk.note') }}</span>
      </form>
      <form v-if="task.awaitingRunCommand && task.checkout?.state === 'ready'" class="dev-ask" data-testid="run-ask" @submit.prevent="runCommandText.trim() && emit('setRunCommand', runCommandText)">
        <label>
          {{ t('chat.runAsk', { project: project.name }) }}
          <input v-model="runCommandText" type="text" spellcheck="false" autocomplete="off" :aria-label="t('chat.runAsk.aria')" placeholder="./gradlew run" />
        </label>
        <div v-if="runSuggestions.length > 1" class="chips">
          <button v-for="c in runSuggestions" :key="c" type="button" class="chip" @click="runCommandText = c">{{ c }}</button>
        </div>
        <div class="dev-ask-buttons">
          <button type="submit" :disabled="!runCommandText.trim()">{{ t('chat.runAsk.start') }}</button>
          <button type="button" class="secondary" @click="emit('setRunCommand', '')">{{ t('chat.runAsk.cancel') }}</button>
        </div>
        <span class="dim">{{ t('chat.runAsk.note') }}</span>
      </form>
      <pre v-if="showRunLog && task.run?.log.length" class="dev-log-pre" data-testid="run-log">{{ task.run.log.join('\n') }}</pre>
      <pre v-if="showDevLog && task.devServer?.log.length" class="dev-log-pre" data-testid="dev-log">{{ task.devServer.log.join('\n') }}</pre>
      </div>
      <div class="agent-choice">
        <select v-model="agentValue" data-testid="agent-select" :disabled="agentLocked" :aria-label="t('chat.agent.aria')" :title="agentLocked ? t('chat.agent.locked') : t('chat.agent.title')">
          <option v-for="h in HARNESS_IDS" :key="h" :value="h">{{ t('chat.agent.option', { value: harnessLabel(h) }) }}</option>
        </select>
        <select v-if="models.length" v-model="modelValue" data-testid="model-select" :aria-label="t('chat.model.aria')" :title="t('chat.model.title')">
          <option value="">{{ t('chat.model.option', { value: defaultModelLabel(agentValue) }) }}</option>
          <option v-for="m in models" :key="m" :value="m">{{ t('chat.model.option', { value: m }) }}</option>
        </select>
        <select v-if="efforts.length" v-model="effortValue" data-testid="effort-select" :aria-label="t('chat.effort.aria')" :title="t('chat.effort.title')">
          <option value="">{{ t('chat.effort.option', { value: defaultEffortLabel(agentValue) }) }}</option>
          <option v-for="e in efforts" :key="e" :value="e">{{ t('chat.effort.option', { value: e }) }}</option>
        </select>
        <small v-if="choicePending && (models.length || efforts.length)" class="pending-note" data-testid="choice-pending">{{ t('chat.choice.pending') }}</small>
      </div>
    </header>

    <div ref="transcript" class="transcript" role="log" @contextmenu="onTranscriptMenu" aria-live="polite" aria-relevant="additions" tabindex="0" :aria-label="t('chat.transcript')" :aria-busy="isBusy(task) && task.status === 'running' ? true : undefined">
      <TaskTypePicker v-if="!task.type" @pick="emit('pick', $event)" @edit-file="emit('editFile')" />
      <div v-else-if="task.checkout?.state === 'error'" class="clone-failed">
        <p class="msg error">{{ task.checkout.error }}</p>
        <template v-if="task.checkout.retryable && !task.archived">
          <p v-if="lfsFailed" class="hint" data-testid="lfs-hint">{{ t('chat.co.lfsHint') }}</p>
          <div class="clone-failed-buttons">
            <button type="button" class="dev-btn" data-testid="retry-clone" @click="retryClone(task)">{{ t('chat.co.retry') }}</button>
            <button v-if="lfsFailed" type="button" class="dev-btn" data-testid="retry-clone-no-lfs" @click="retryClone(task, true)">{{ t('chat.co.skipLfs') }}</button>
          </div>
        </template>
      </div>
      <div v-else-if="task.checkout?.state === 'cloning'" class="clone">
        <div class="hint">{{ t('chat.hint.cloning') }}</div>
        <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="task.checkout.percent"
             :aria-label="t('chat.clone.aria', { n: task.checkout.percent })">
          <div class="fill" :style="{ width: task.checkout.percent + '%' }" />
          <span>~{{ task.checkout.percent }}%</span>
        </div>
        <pre class="log">{{ task.checkout.log.join('\n') }}</pre>
      </div>
      <div v-else-if="task.checkout?.state === 'setup'" class="clone">
        <div class="hint">{{ t('chat.hint.setup') }}</div>
        <pre class="log">{{ task.checkout.log.slice(-40).join('\n') || t('chat.starting') }}</pre>
      </div>
      <p v-else-if="!task.messages.length" class="hint">{{ t('chat.hint.start') }}</p>
      <div v-if="task.checkout?.state === 'ready' && task.checkout.installing" class="clone" data-testid="install-hint">
        <div class="hint">{{ t('chat.hint.installing') }}</div>
        <pre class="log">{{ task.checkout.installing.log.slice(-40).join('\n') || t('chat.starting') }}</pre>
      </div>
      <template v-for="g in groups" :key="g.key">
        <div v-if="g.kind === 'tools'" class="tools">
          <TranscriptItem v-for="e in g.entries" :key="e.index" :data-msg-index="e.index" :item="e.item" :root="root" :agent="agentLabel" @decide="(i, m) => emit('decide', i, m)" />
        </div>
        <TranscriptItem v-else :data-msg-index="g.entry.index" :item="g.entry.item" :root="root" :agent="agentLabel" @decide="(i, m) => emit('decide', i, m)" />
      </template>
      <ReviewDraft v-if="task.reviewDraft" :task="task" />
      <div v-if="isBusy(task) && task.checkout?.state === 'ready' && task.messages.length" class="hint working"><template v-if="task.status === 'running'">{{ t('chat.working') }}<template v-if="elapsed"> {{ elapsed }}</template></template><template v-else-if="task.status === 'background'">{{ t('chat.background') }}</template><template v-else>{{ t('chat.waiting') }}</template>
        <button type="button" class="interrupt-btn" data-testid="interrupt" :title="t('chat.interrupt.title')" @click="emit('interrupt')">{{ t('chat.interrupt') }}</button>
        <button v-if="showProgress" type="button" class="secondary progress-btn" :disabled="progressPending" :title="t('chat.progress.title')" @click="emit('progress')">{{ t('chat.progress') }}</button>
      </div>
      <div v-if="queueHeld(task)" class="hint held" data-testid="queue-held">{{ t('chat.queued.held') }}
        <button type="button" class="send-now-btn" :disabled="task.checkout?.state !== 'ready'" :title="t('chat.queued.sendNow.title')" @click="emit('releaseQueue')">{{ t('chat.queued.sendNow') }}</button>
      </div>
      <div v-for="q in task.queued" :key="q.id" class="queued" data-testid="queued-message">
        <button type="button" class="queued-force" :disabled="task.checkout?.state !== 'ready'" :title="t('chat.queued.force.title')" :aria-label="t('chat.queued.force')" @click="emit('forceSend', q.id)">
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" /></svg>
        </button>
        <div class="plain queued-bubble">{{ q.text }}</div>
        <button type="button" class="queued-cancel" :title="t('chat.queued.cancel')" :aria-label="t('chat.queued.cancel')" @click="emit('cancelQueued', q.id)">×</button>
      </div>
      <button v-if="canResend(task)" type="button" class="resend" @click="emit('resend')">{{ t('chat.resend') }}</button>
    </div>

    <div v-if="task.finish" class="finish-overlay" role="status">
      <div class="finish-card">
        <strong>{{ t('chat.done.willArchive', { until: untilText(task.finish.mode) }) }}</strong>
        <p v-if="task.finish.note">{{ task.finish.note }}<template v-if="task.finish.pendingRuns?.length"> (<template v-for="(r, i) in task.finish.pendingRuns" :key="i"><template v-if="i">, </template><a v-if="r.url" :href="r.url" target="_blank" rel="noopener noreferrer">{{ r.name }}</a><template v-else>{{ r.name }}</template></template>)</template></p>
        <button type="button" @click="emit('cancelDone')">{{ t('common.cancel') }}</button>
      </div>
    </div>
    <div v-if="task.finishError" class="finish failed" role="alert"><a v-if="task.finishErrorUrl" :href="task.finishErrorUrl" target="_blank" rel="noopener noreferrer" :title="t('chat.ci.title')">{{ task.finishError }}</a><template v-else>{{ task.finishError }}</template><button v-if="task.finishCiFailed" type="button" class="auto-fix" :disabled="task.checkout?.state !== 'ready'" :title="t('chat.autoFix.title')" @click="emit('autoFix')">{{ t('chat.autoFix') }}</button></div>

    <form class="input" :class="{ dragging }" @submit.prevent="submit" @dragover="onDragOver" @dragleave="dragging = false" @drop="onDrop">
      <ul v-if="task.attachments?.length" class="attachments" :aria-label="t('chat.attachments')" data-testid="attachments">
        <li v-for="a in task.attachments" :key="a.path"><span class="att-name" :title="a.path">{{ a.name }}</span><button type="button" class="att-remove" :aria-label="t('chat.attachment.remove', { name: a.name })" @click="removeAttachment(task, a.path)">×</button></li>
      </ul>
      <ul v-if="completions.length" id="slash-completions" class="completions" role="listbox" :aria-label="t('chat.commands')" data-testid="slash-completions">
        <li v-for="(c, i) in completions" :key="c.name" :id="`slash-option-${i}`" role="option" :aria-selected="i === picked" :class="{ picked: i === picked }" @mousedown.prevent="complete(c.name)">
          <code>/{{ c.name }}</code><span v-if="c.description" class="cmd-desc">{{ c.description }}</span>
        </li>
      </ul>
      <textarea ref="box" data-chat-input v-model="draft" rows="4" spellcheck="true" :aria-label="t('chat.input')" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" :aria-expanded="completions.length > 0" aria-controls="slash-completions" :aria-activedescendant="completions.length ? `slash-option-${picked}` : undefined" @keydown="onKey" @input="onInput" @paste="onPaste"
        :placeholder="placeholder" />
      <div class="actions">
        <button type="button" class="secondary" :disabled="!canEngage()" :aria-pressed="engaged" :title="t('chat.engage.title')" @click="emit('engage')">{{ t('chat.engage') }}</button>
        <button v-if="task.uploaded" type="button" :disabled="task.checkout?.state !== 'ready' || !!task.finish" :title="task.finish ? t('chat.done.waiting', { until: untilText(task.finish.mode) }) : t('chat.done.title', { until: untilText(doneWhenFor(project)) })" @click="emit('done')">{{ t('chat.done') }}</button>
        <button v-else-if="nothingToContribute" type="button" :title="t('chat.archive.title')" @click="emit('archive')">{{ t('chat.archive') }}</button>
        <button v-else type="button" :disabled="!canUpload()" :title="hasUnsavedWork(task) ? t('chat.upload.title') : t('chat.upload.nothing')" @click="emit('upload')">{{ t('chat.upload') }}</button>
        <button type="submit" :disabled="!canSend()" :title="isBusy(task) ? t('chat.queue.title') : t('chat.send.title')">{{ t('chat.send') }}</button>
      </div>
    </form>
  <DiffDialog v-if="task.checkout?.state === 'ready'" :open="diffOpen" :cwd="task.checkout.path" :target="gitTargetFor(project)" @close="diffOpen = false" />
  <ContextMenu v-if="copyMenu" :items="copyMenu.items" :x="copyMenu.x" :y="copyMenu.y" @close="copyMenu = undefined" />
  </div>
</template>

<style scoped>
.transcript :deep(.found) { animation: found-flash 1.6s ease-out; }
@keyframes found-flash { from { background: var(--bg-selected); } to { background: transparent; } }
.chat { display: flex; flex-direction: column; height: 100%; position: relative; }
.finish-overlay { position: absolute; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--bg, #000) 65%, transparent); backdrop-filter: blur(1px); }
.finish-card { display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 420px; padding: 24px 32px; text-align: center; border: 1px solid var(--border); border-radius: 8px; background: var(--bg, #fff); box-shadow: 0 8px 32px rgba(0,0,0,.35); }
.finish-card strong { font-size: 1.3rem; }
.finish-card p { margin: 0; color: var(--fg-dim); overflow-wrap: anywhere; }
.title-row { display: flex; align-items: baseline; gap: 12px; }
.title-row h2 { min-width: 0; }
.head-main { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; }
.agent-choice { flex: 0 1 auto; max-width: 40%; display: flex; flex-direction: column; align-items: stretch; gap: 4px; }
.pending-note { color: var(--muted, var(--fg)); opacity: 0.7; font-size: 0.8rem; }
.agent-choice select { width: 100%; min-width: 0; text-overflow: ellipsis; font: inherit; font-size: 0.923rem; padding: 2px 4px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.agent-choice select:disabled { background: var(--bg-hover); color: var(--fg-dim); opacity: 1; cursor: not-allowed; }
.diffstat { font-family: ui-monospace, monospace; font-size: 13px; white-space: nowrap; background: none; border: none; padding: 0 0.25rem; color: inherit; cursor: pointer; border-radius: 4px; }
.diffstat:hover { background: var(--bg-hover); }
.diffstat .add { color: var(--c-done); }
.diffstat .del { color: var(--c-error); }
header { display: flex; align-items: stretch; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 1.077rem; }
.desc { margin: 4px 0 0; min-height: 24px; color: var(--fg); cursor: pointer; white-space: pre-wrap; overflow-wrap: anywhere; }
.desc.clamped { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.completions { position: absolute; left: 0; right: 0; bottom: 100%; margin: 0 0 4px; padding: 4px; list-style: none; max-height: 240px; overflow-y: auto; z-index: 10; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); box-shadow: 0 4px 16px rgba(0,0,0,.25); }
.completions li { display: grid; grid-template-columns: minmax(8rem, max-content) 1fr; gap: 16px; align-items: baseline; padding: 4px 8px; border-radius: 4px; cursor: pointer; }
.completions li.picked { background: color-mix(in srgb, var(--c-running) 18%, transparent); }
.completions code { white-space: nowrap; }
.cmd-desc { min-width: 0; color: var(--fg-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.resend { align-self: flex-start; margin: 4px 0; }
.meta { color: var(--fg-dim); font-size: 0.923rem; margin-top: auto; padding-top: 2px; }
code { font-size: 0.846rem; }
.transcript { flex: 1; overflow: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; }
.tools { flex: none; display: flex; flex-wrap: wrap; gap: 6px; align-items: flex-start; }
.port { color: var(--c-running); text-decoration: none; }
.port:hover { text-decoration: underline; }
.port .external { margin-left: 3px; vertical-align: -1px; }
.setup-warning { margin-top: 6px; padding: 6px 10px; border: 1px solid var(--c-await); border-radius: 6px; background: color-mix(in srgb, var(--c-await) 12%, transparent); font-size: 0.923rem; overflow-wrap: anywhere; }
.setup-warning .dim, .dev-ask .dim { color: var(--fg-dim); }
.dev-status { margin-left: 4px; }
.dev-status.running { color: var(--c-done); }
.dev-status.failed { color: var(--c-error); }
.tool-error { margin-left: 6px; color: var(--danger, #c0392b); }
.dev-btn { margin-left: 4px; padding: 0 8px; min-height: 24px; font-size: 0.846rem; background: var(--bg); color: var(--fg); border: 1px solid var(--border); }
.dev-ask { margin-top: 6px; padding: 8px 10px; border: 1px solid var(--c-running); border-radius: 6px; display: flex; flex-direction: column; gap: 6px; font-size: 0.923rem; }
.dev-ask label { display: flex; flex-direction: column; gap: 4px; }
.dev-ask input { font: 0.923rem ui-monospace, monospace; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.chips, .dev-ask-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { padding: 1px 8px; font: 0.846rem ui-monospace, monospace; background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); border-radius: 10px; }
.dev-ask button.secondary { background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); }
.dev-log-pre { margin: 6px 0 0; padding: 6px 8px; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 0.846rem ui-monospace, monospace; background: var(--bg-hover); border: 1px solid var(--border); border-radius: 6px; color: var(--fg); }
.msg.error { color: var(--c-error); }
.clone-failed { display: flex; flex-direction: column; gap: 8px; }
.clone-failed .msg { white-space: pre-wrap; overflow-wrap: anywhere; }
.clone-failed-buttons { display: flex; flex-wrap: wrap; gap: 4px; }
.clone { display: flex; flex-direction: column; gap: 8px; }
.bar { position: relative; height: 18px; border: 1px solid var(--border); border-radius: 9px; background: var(--bg-hover); overflow: hidden; }
.fill { height: 100%; background: var(--c-running); opacity: .35; transition: width .25s ease-out; }
.bar span { position: absolute; inset: 0; display: grid; place-items: center; font-size: 0.846rem; font-variant-numeric: tabular-nums; }
.log { margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-hover); font: 0.923rem ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.hint { color: var(--fg-dim); margin: 0; }
.working, .held { display: flex; align-items: center; gap: 8px; }
.progress-btn, .interrupt-btn, .send-now-btn { padding: 0 8px; font-size: 0.846rem; }
.interrupt-btn { background: #f4b6c8; color: #6b1230; }
.queued { position: relative; align-self: flex-end; display: flex; align-items: center; gap: 6px; max-width: 80%; }
.queued-bubble, .queued-cancel { opacity: .55; }
.queued-force { flex: none; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border-radius: 12px; }
:root:is([data-theme='dark'], [data-theme='vdu']) :is(.queued-bubble, .queued-cancel) { opacity: .65; }
.queued-bubble { min-width: 0; background: var(--bg-selected); padding: 8px 28px 8px 12px; border-radius: 10px; }
.queued-cancel { position: absolute; top: 3px; right: 5px; width: 18px; height: 18px; padding: 0; border-radius: 9px; line-height: 16px; font-size: 14px; background: transparent; color: var(--fg); }
.queued-cancel:hover { background: var(--bg-hover); }
.input { position: relative; display: flex; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); align-items: stretch; }
.finish { display: flex; gap: 8px; align-items: baseline; padding: 6px 16px; border-top: 1px solid var(--border); font-size: 0.923rem; background: color-mix(in srgb, var(--c-await) 12%, transparent); }
.finish.failed { background: color-mix(in srgb, var(--c-error) 12%, transparent); }
.finish .auto-fix { padding: 1px 8px; font-size: 0.846rem; }
.finish .link { border: 0; background: none; padding: 0; color: var(--c-running); cursor: pointer; text-decoration: underline; }
button.secondary { background: var(--bg-hover); color: var(--fg); border: 1px solid var(--border); }
.actions { display: flex; flex-direction: column; gap: 6px; }
textarea { flex: 1; resize: none; font: inherit; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); }
.input.dragging textarea { outline: 2px dashed var(--c-running); outline-offset: -1px; }
.attachments { list-style: none; margin: 0 0 6px; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.attachments li { display: flex; align-items: center; gap: 4px; padding: 2px 4px 2px 8px; border: 1px solid var(--border); border-radius: 12px; font-size: 0.846rem; max-width: 100%; }
.att-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.att-remove { border: 0; background: transparent; padding: 0 4px; cursor: pointer; color: inherit; }
textarea:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
button { font: inherit; padding: 7px 16px; border: 0; border-radius: 6px; background: var(--c-running); color: var(--on-accent); cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
</style>
