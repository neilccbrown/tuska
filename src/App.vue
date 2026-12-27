<script setup lang="ts">
import { effortChoices, loadAgentModels, modelChoices } from './model/agentModels'
import CogIcon from './components/CogIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ArchiveDialog from './components/ArchiveDialog.vue'
import CiRunBrowser from './components/CiRunBrowser.vue'
import ChatView from './components/ChatView.vue'
import EngagePane from './components/EngagePane.vue'
import FileBrowser, { type FileViewState } from './components/FileBrowser.vue'
import GitLabSignIn from './components/GitLabSignIn.vue'
import { gitlabSignInFor } from './model/gitlab'
import HistoryView from './components/HistoryView.vue'
import IssueBrowser from './components/IssueBrowser.vue'
import PullRequestBrowser from './components/PullRequestBrowser.vue'
import ProjectSearch from './components/ProjectSearch.vue'
import type { HitSource } from './model/search'
import ProjectDialog from './components/ProjectDialog.vue'
import RemoveProjectDialog from './components/RemoveProjectDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import ShortcutHelp from './components/ShortcutHelp.vue'
import { DOUBLE_ESC_MS, isBareHelp, matchShortcut, type ShortcutId } from './model/shortcuts'
import { isBusy } from './model/taskState'
import SplitPane from './components/SplitPane.vue'
import TaskList from './components/TaskList.vue'
import UsageMeter from './components/UsageMeter.vue'
import { HARNESSES, type HarnessId } from '../electron/agentEvents'
import { LOCALES, locale, t, type MessageKey } from './i18n'
import { platform } from './platform'
import { leaveFile } from './model/fileEditing'
import { busyAgentCount, availableUpdate, cacheWarningReason, dismissCacheWarning, dogfoodEnabled, dogfoodState, dogfoodStatus, dogfoodUpdate, initDogfood } from './model/dogfood'
import { HARNESS_IDS, harnessLabel } from './model/harness'
import { defaultAiFor, defaultEffortLabel, defaultHarness, defaultModelLabel, harnessFor, setDefaultAi, theme } from './model/settings'
import { useTabDot } from './model/tabDot'
import { taskLabel } from './model/taskLabel'
import { newTaskLabel } from './model/newTaskLabel'
import type { DoneWhen } from './model/types'
import {
  addProject, removeProject, addTask, archiveRequest, archiveRequestTask, cancelArchive, chooseType, startFreeText, emptiedPrompt, confirmArchive, pickIssue, pickCiRuns, pickPullRequest, cancelPicker,
  projects, jumpTo, askProgress, interruptTask, requestArchive, respondApproval, resendLastPrompt, autoFixCi, selected, selectedId, sendPrompt, cancelQueued, forceSend, releaseQueue, uploadTask, sendEngage, finishEngage, resumeEngage, markDone, cancelFinish, setDevCommand, startDevServer, stopDevServer, runCommand, stopRunCommand, setRunCommand, unarchive, runSignIn, removalFailures, dismissRemovalFailure,
} from './model/store'

/** Where to look for tickets: the upstream repo first (forks usually have no issues of their own), then origin. */
const issueSources = (p: { gitUrl: string; upstreamUrl?: string }) =>
  p.upstreamUrl && p.upstreamUrl !== p.gitUrl
    ? [{ label: 'Upstream', url: p.upstreamUrl }, { label: 'Origin', url: p.gitUrl }]
    : [{ label: 'Origin', url: p.gitUrl }]

/** Where to look for CI runs: origin first (where the user's own pushes run), then upstream. */
const ciSources = (p: { gitUrl: string; upstreamUrl?: string }) =>
  p.upstreamUrl && p.upstreamUrl !== p.gitUrl
    ? [{ label: 'Origin', url: p.gitUrl }, { label: 'Upstream', url: p.upstreamUrl }]
    : [{ label: 'Origin', url: p.gitUrl }]

/** null = closed; 'new' = adding; otherwise the id of the project being edited. */
/** "HH:MM" if `iso` is today, otherwise "YYYY-MM-DD HH:MM" (local time). */
function formatUpdated(iso: string) {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  const n = new Date()
  const today = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`
  return day === today ? time : `${day} ${time}`
}

/** Whether the selected task's Engage pane (a second chat, to the right of the task's) is open. It is kept on the task, so it survives switching tasks and restarting. */
const engageShown = computed(() => !!selected.value?.task.engageOpen)

const baseUrl = import.meta.env.BASE_URL
const removeRequest = ref<string | null>(null)
const removeRequestProject = computed(() => projects.value.find((p) => p.id === removeRequest.value))
function confirmRemove() {
  if (removeRequest.value) removeProject(removeRequest.value)
  removeRequest.value = null
}
const projectDialog = ref<'new' | null>(null)
/** Which settings dialog is open: the global one, or a project's overrides (by id). */
const settingsFor = ref<'global' | string | null>(null)
/** The tab the settings dialog opens on (the first when undefined). */
const settingsSection = ref<string>()
const openSettings = (section?: string) => { settingsSection.value = section; settingsFor.value = 'global' }
const settingsProject = computed(() => projects.value.find((p) => p.id === settingsFor.value))
/**
 * What fills the right-hand pane instead of a task: a project's shared files (read-only), or one task's own files
 * (editable). `path` and `line` are a file to open straight away.
 */
const filesTarget = ref<{ projectId: string; taskId?: string; path?: string; line?: number } | null>(null)
/** Tasks left while in their file view, and the file each had open, so coming back returns to it. */
const taskFiles = new Map<string, FileViewState>()
function showTaskFiles(projectId: string, taskId: string, path?: string, line?: number) {
  const prev = taskFiles.get(taskId)
  taskFiles.set(taskId, { open: [], scroll: 0, treeWidth: null, ...prev, path, ...(path !== prev?.path && { scroll: 0 }) })
  filesTarget.value = { projectId, taskId, path, line }
}
function closeFiles() {
  if (filesTarget.value?.taskId) taskFiles.delete(filesTarget.value.taskId)
  filesTarget.value = null
}
/** Whose commit history fills the right-hand pane: a project's shared repository, or one task's checkout. */
const historyTarget = ref<{ projectId: string; taskId?: string } | null>(null)
const historyProject = computed(() => projects.value.find((p) => p.id === historyTarget.value?.projectId))
const historyTask = computed(() => historyProject.value?.tasks.find((t) => t.id === historyTarget.value?.taskId))
async function onShowHistory(projectId: string) {
  if (!await leaveFile()) return
  searchProjectId.value = null
  filesTarget.value = null
  historyTarget.value = { projectId }
}
async function onShowTaskHistory(taskId: string) {
  const project = projects.value.find((p) => p.tasks.some((t) => t.id === taskId))
  if (!project || !await leaveFile()) return
  selectedId.value = taskId
  searchProjectId.value = null
  filesTarget.value = null
  historyTarget.value = { projectId: project.id, taskId }
}
/** The project whose conversation search fills the right-hand pane, and what was typed there (kept per project). */
const searchProjectId = ref<string | null>(null)
const searchQueries = new Map<string, { query: string; regex: boolean }>()
const searchProject = computed(() => projects.value.find((p) => p.id === searchProjectId.value))
async function onProjectSearch(projectId: string) {
  if (!await leaveFile()) return
  filesTarget.value = null
  historyTarget.value = null
  searchProjectId.value = projectId
}
async function onSearchSelect(taskId: string, index?: number, source: HitSource = 'task') {
  await onSelect(taskId)
  if (selectedId.value !== taskId) return // refused to leave an unsaved file
  // An Engage hit opens that pane; a finished Engage conversation is not shown, only listed there to resume.
  if (source !== 'task') selected.value!.task.engageOpen = true
  jumpTo.value = index === undefined || source === 'past' ? null : { taskId, index, ...(source === 'engage' && { pane: 'engage' as const }) }
}
const filesProject = computed(() => projects.value.find((p) => p.id === filesTarget.value?.projectId))
const filesTask = computed(() => filesProject.value?.tasks.find((t) => t.id === filesTarget.value?.taskId))

async function onSelect(id: string) {
  if (!await leaveFile()) return
  selectedId.value = id
  const projectId = projects.value.find((p) => p.tasks.some((t) => t.id === id))?.id
  const remembered = taskFiles.get(id)
  searchProjectId.value = null
  historyTarget.value = null
  filesTarget.value = remembered && projectId ? { projectId, taskId: id, path: remembered.path } : null
}
async function onAddTask(projectId: string) {
  if (!await leaveFile()) return
  addTask(projectId)
  // ChatView keeps focus in the task list after a click there; a new task should put the cursor in its prompt box instead.
  if (document.activeElement?.closest('.side-list')) (document.activeElement as HTMLElement).blur()
}
async function onShowFiles(projectId: string) {
  if (await leaveFile()) { searchProjectId.value = null; historyTarget.value = null; filesTarget.value = { projectId } }
}
async function onShowTaskFiles(taskId: string) {
  const project = projects.value.find((p) => p.tasks.some((t) => t.id === taskId))
  if (!project || !await leaveFile()) return
  selectedId.value = taskId
  historyTarget.value = null
  showTaskFiles(project.id, taskId, taskFiles.get(taskId)?.path)
}
/** Edit on a file of the shared repository: a new task (with its own checkout) opens that file for editing. */
function onEditFile(path: string, line?: number) {
  const projectId = filesTarget.value?.projectId
  if (!projectId) return
  addTask(projectId) // selects the new task
  if (selectedId.value) showTaskFiles(projectId, selectedId.value, path, line)
}

watch(selectedId, (id) => { searchProjectId.value = null; if (historyTarget.value && historyTarget.value.taskId !== id) historyTarget.value = null; if (filesTarget.value && filesTarget.value.taskId !== id) filesTarget.value = null }) // selecting another task leaves the file view

// What is wrong with each coding agent in use (not installed, or not signed in), found before a prompt fails.
const agentProblems = ref<Partial<Record<HarnessId, 'missing' | 'signed-out'>>>({})
/** Agents whose check came back fine (so "not checked yet" and "fine" can be told apart). */
const agentsOk = ref<Partial<Record<HarnessId, true>>>({})
const agentsInUse = computed(() => new Set<HarnessId>(['claude', defaultHarness.value, ...projects.value.map(harnessFor)]))
// Every agent is checked at the start, so that one that works can be told from none (a failed check itself is ignored);
// a problem is only reported for Claude Code and the agents in use. A newly used agent is checked again.
for (const h of HARNESS_IDS) checkAgent(h)
watch(agentsInUse, (now, before) => {
  for (const h of now) if (before && !before.has(h)) checkAgent(h)
})
/** Claude Code is always checked, but a missing one is no complaint while another agent is working. */
const claudeMissing = computed(() => agentProblems.value.claude === 'missing' && !HARNESS_IDS.some((h) => h !== 'claude' && agentsOk.value[h]))
const visibleProblems = computed(() => HARNESS_IDS.filter((h) => agentProblems.value[h] && (h === 'claude' ? true : agentsInUse.value.has(h)) && (h !== 'claude' || agentProblems.value.claude !== 'missing' || claudeMissing.value)))
function checkAgent(h: HarnessId) {
  platform.checkAgent?.(h).then((r) => { agentProblems.value = { ...agentProblems.value, [h]: r.ok ? undefined : r.problem }; agentsOk.value = { ...agentsOk.value, [h]: r.ok ? true : undefined } }).catch(() => { /* ignore */ })
}
// A sign-in can expire while the app is open, which only a run finds out.
watch(runSignIn, (run) => {
  if (!run || (!run.signedOut && agentProblems.value[run.harness] !== 'signed-out')) return
  agentProblems.value = { ...agentProblems.value, [run.harness]: run.signedOut ? 'signed-out' : undefined }
  agentsOk.value = { ...agentsOk.value, [run.harness]: run.signedOut ? undefined : true }
})
// Signing in happens outside the app, so look again when the user comes back to it.
const recheckSignedOut = () => { for (const h of HARNESS_IDS) if (agentProblems.value[h] === 'signed-out') checkAgent(h) }
window.addEventListener('focus', recheckSignedOut)
onBeforeUnmount(() => window.removeEventListener('focus', recheckSignedOut))
const canSignIn = (h: HarnessId) => h === 'claude' && agentProblems.value[h] === 'signed-out' && !!platform.signInClaude
const signInError = ref('')
function signIn() {
  signInError.value = ''
  platform.signInClaude?.().catch((e: unknown) => { signInError.value = t('agent.signIn.failed', { error: e instanceof Error ? e.message : String(e) }) })
}
const helpOpen = ref(false)
let lastEscape = 0

/** Is the key press going to something that edits text, where a bare "?" should type a question mark? */
const typingTarget = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || !!el.closest('.cm-editor'))

function pickAdjacentTask(step: 1 | -1) {
  const ids = projects.value.flatMap((p) => p.tasks.filter((t) => !t.archived).map((t) => t.id))
  if (!ids.length) return
  const i = selectedId.value ? ids.indexOf(selectedId.value) : -1
  void onSelect(ids[i < 0 ? (step === 1 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, i + step))])
}
function newTaskHere() {
  const p = selected.value?.project ?? filesProject.value ?? historyProject.value ?? projects.value[0]
  if (p) void onAddTask(p.id)
}
function toggleFiles() {
  if (filesTarget.value) closeFiles()
  else if (selectedId.value) void onShowTaskFiles(selectedId.value)
}
const clickIn = (selector: string) => {
  document.querySelector<HTMLButtonElement>(`.item.approval ${selector}:not(:disabled)`)?.click()
}
function runShortcut(id: ShortcutId) {
  const task = selected.value?.task
  switch (id) {
    case 'focusChat': document.querySelector<HTMLElement>('[data-chat-input]')?.focus(); break
    case 'newTask': newTaskHere(); break
    case 'prevTask': pickAdjacentTask(-1); break
    case 'nextTask': pickAdjacentTask(1); break
    case 'files': toggleFiles(); break
    case 'engage': if (task?.type && task.checkout?.state === 'ready') task.engageOpen = !task.engageOpen; break
    case 'settings': openSettings(); break
    case 'interrupt': if (task && isBusy(task)) interruptTask(task); break
    case 'allow': clickIn('[data-allow]'); break
    case 'deny': clickIn('[data-deny]'); break
    case 'help': helpOpen.value = !helpOpen.value; break
  }
}
function onGlobalKey(e: KeyboardEvent) {
  if (e.isComposing) return
  const modalOpen = !!document.querySelector('dialog[open]')
  if (e.key === 'Escape') {
    // Escape twice quickly interrupts the agent, unless the first one just closed something (a dialog, menu, rename or completion list).
    const now = Date.now()
    const double = now - lastEscape < DOUBLE_ESC_MS
    lastEscape = e.defaultPrevented || modalOpen || document.querySelector('[role="menu"]') || (e.target as HTMLElement | null)?.classList?.contains('rename') ? 0 : now
    if (double && lastEscape) { lastEscape = 0; runShortcut('interrupt') }
    return
  }
  if (modalOpen && !helpOpen.value) return
  const id = matchShortcut(e) ?? (isBareHelp(e) && !typingTarget(e.target) ? 'help' : undefined)
  if (!id) return
  if (helpOpen.value && id !== 'help') return
  if ((id === 'prevTask' || id === 'nextTask') && (e.target as HTMLElement | null)?.closest?.('.cm-editor')) return // there it extends the selection
  e.preventDefault()
  runShortcut(id)
}
onMounted(() => {
  initDogfood()
  window.addEventListener('keydown', onGlobalKey)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKey))

// Tell screen-reader users when a task, which may be in the background, needs them or has finished.
const announcement = ref('')
const taskStatuses = computed(() => projects.value.flatMap((p) => p.tasks.map((x) => [x.id, x.status, taskLabel(x)] as const)))
watch(taskStatuses, (now, before) => {
  const was = new Map((before ?? []).map(([id, status]) => [id, status]))
  const lines: string[] = []
  for (const [id, status, label] of now) {
    const prev = was.get(id)
    if (prev === undefined || prev === status) continue
    const key = ({ 'awaiting-input': 'a11y.task.awaiting', error: 'a11y.task.error', done: 'a11y.task.done' } as Partial<Record<string, MessageKey>>)[status]
    if (key) lines.push(t(key, { task: label }))
  }
  if (lines.length) announcement.value = lines.join('. ')
})

useTabDot()

// Quitting kills running agents, so ask first. Electron's main process does the asking (we just tell it the count);
// in a browser, closing or reloading the tab only drops the page (the agents live in the backend) but is still worth a prompt.
const busyCount = computed(() => busyAgentCount())
watch(busyCount, (n) => { void platform.reportBusyAgents?.(n) }, { immediate: true })
function onBeforeUnload(e: BeforeUnloadEvent) {
  // A dogfood restart was already confirmed, and the page reloads itself afterwards.
  if (platform.reportBusyAgents || !busyCount.value || ['working', 'restarting'].includes(dogfoodState.value.phase)) return
  e.preventDefault()
  e.returnValue = ''
}
window.addEventListener('beforeunload', onBeforeUnload)
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

function onDogfood() {
  const busy = busyAgentCount()
  if (busy && !window.confirm(`${busy === 1 ? 'An agent is' : `${busy} agents are`} still working, and restarting will stop ${busy === 1 ? 'it' : 'them'}. You can resume ${busy === 1 ? 'its' : 'their'} session afterwards, but the current turn will be lost. Update and restart anyway?`)) return
  void dogfoodUpdate()
}

/** Up/Down (and Home/End) move focus between the visible buttons of the task list; Enter/Space activate the focused one natively. */
function onListKey(e: KeyboardEvent) {
  const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End']
  if (!keys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const target = e.target as HTMLElement
  if (target.tagName === 'INPUT') return // inline rename
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter((b) => b.offsetParent !== null)
  const i = items.indexOf(target.closest('button') as HTMLButtonElement)
  if (i < 0) return
  e.preventDefault()
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
  items[next]?.focus()
}

function onSaveProject(gitUrl: string, upstreamUrl: string | undefined, devCommand: string, contributeCommand: string, doneWhen: DoneWhen, gitTarget: string, runCommand: string, trusted: boolean) {
  addProject(gitUrl, upstreamUrl, devCommand, contributeCommand, doneWhen, gitTarget, runCommand, trusted)
  projectDialog.value = null
}

// The first-run screen's model and effort are those of the default agent.
const firstAi = computed(() => defaultAiFor(defaultHarness.value))
const firstModels = computed(() => modelChoices(defaultHarness.value, firstAi.value.model))
const firstEfforts = computed(() => effortChoices(defaultHarness.value, firstAi.value.model, firstAi.value.effort))
watch(defaultHarness, (h) => { void loadAgentModels(h) }, { immediate: true })
</script>

<template>
  <div class="sr-only" aria-live="polite" aria-atomic="true">{{ announcement }}</div>
  <div v-if="cacheWarningReason" class="cache-banner" role="alert" data-testid="cache-banner">
    <span><strong>The prompt cache estimate may be broken.</strong> {{ cacheWarningReason }} Details are in cache-anomalies.jsonl in the data folder.</span>
    <button type="button" @click="dismissCacheWarning">Dismiss</button>
  </div>
  <SplitPane storage-key="tuska.taskListWidth" :initial="340">
    <template #left>
      <div class="side">
      <UsageMeter :show-claude="agentProblems.claude !== 'missing'" />
      <div class="side-list" @keydown="onListKey">
      <TaskList :projects="projects" :selected-id="selectedId" @select="onSelect" @add-task="onAddTask" @archive="requestArchive" @unarchive="unarchive" @remove-project="removeRequest = $event" @show-files="onShowFiles" @show-task-files="onShowTaskFiles" @show-history="onShowHistory" @show-task-history="onShowTaskHistory" @project-search="onProjectSearch" @project-settings="settingsSection = undefined; settingsFor = $event" />
      <button class="add-project" :title="t('app.projectExplain')" @click="projectDialog = 'new'">{{ t('project.new') }}</button>
      </div>
      <p v-for="h in visibleProblems" :key="h" class="dogfood-note error" role="alert" :data-testid="`agent-problem-${h}`">{{ t(`agent.${agentProblems[h]}.${h}` as MessageKey) }}<template v-if="agentProblems[h] === 'missing'"> <a :href="HARNESSES[h].installUrl" target="_blank" rel="noopener noreferrer">{{ t('agent.install') }}</a></template><template v-if="canSignIn(h)"> <button type="button" class="sign-in" @click="signIn">{{ t('agent.signIn') }}</button><template v-if="signInError"> {{ signInError }}</template></template></p>
      <p v-for="f in removalFailures" :key="f.taskId" class="dogfood-note error" role="alert" data-testid="removal-failure">{{ t('archive.deleteFailed', { task: f.task, path: f.path, error: f.error }) }} <button type="button" class="sign-in" @click="dismissRemovalFailure(f.taskId)">{{ t('common.close') }}</button></p>
      <p v-if="dogfoodState.message" class="dogfood-note" :class="{ error: dogfoodState.phase === 'error' }" role="status">{{ dogfoodState.message }}</p>
      <div class="side-foot">
        <button class="cog" :aria-label="t('settings.open')" :title="t('settings.open')" @click="openSettings()">
          <CogIcon />
        </button>
        <span v-if="dogfoodEnabled && dogfoodStatus" class="dogfood-status" :title="`Last updated ${new Date(dogfoodStatus.updatedAt).toLocaleString()}`">Updated {{ formatUpdated(dogfoodStatus.updatedAt) }}<template v-if="dogfoodStatus.behind"> ({{ dogfoodStatus.behind }} behind)</template></span>
        <a v-if="!dogfoodEnabled && availableUpdate" class="dogfood-status update-link" :href="availableUpdate.url" target="_blank" rel="noopener noreferrer" data-testid="update-link">{{ t('app.updateTo', { version: availableUpdate.version }) }}</a>
        <button v-if="dogfoodEnabled" class="dogfood" title="git pull, then restart the app" :disabled="dogfoodState.phase === 'working' || dogfoodState.phase === 'restarting'" @click="onDogfood">Dogfood</button>
      </div>
      </div>
    </template>
    <template #right>
      <SplitPane fixed="right" storage-key="tuska.engageWidth" :initial="420" :min="300" :open="engageShown">
      <template #left>
      <ProjectSearch
        v-if="searchProject"
        :key="searchProject.id"
        :project="searchProject"
        :initial-query="searchQueries.get(searchProject.id)?.query"
        :initial-regex="searchQueries.get(searchProject.id)?.regex"
        @query="(query, regex) => searchQueries.set(searchProject!.id, { query, regex })"
        @select="onSearchSelect"
        @close="searchProjectId = null"
      />
      <HistoryView
        v-else-if="historyProject"
        :key="`history/${historyProject.id}/${historyTarget?.taskId ?? ''}`"
        :project="historyProject"
        :task="historyTask"
        @close="historyTarget = null"
      />
      <FileBrowser
        v-else-if="filesProject"
        :key="`${filesProject.id}/${filesTarget?.taskId ?? ''}`"
        :project="filesProject"
        :task="filesTask"
        :initial-path="filesTarget?.path"
        :initial-line="filesTarget?.line"
        :initial-state="filesTarget?.taskId ? taskFiles.get(filesTarget.taskId) : undefined"
        @close="closeFiles"
        @state="(taskId, st) => taskFiles.set(taskId, st)"
        @edit="onEditFile"
      />
      <template v-else-if="selected">
        <IssueBrowser
          v-if="selected.task.type === 'fix-issue' && selected.task.pickingIssue"
          :key="selected.task.id"
          :sources="issueSources(selected.project)"
          :project-name="selected.project.name"
          @pick="pickIssue(selected.task, $event)"
          @cancel="cancelPicker(selected.task)"
        />
        <CiRunBrowser
          v-else-if="selected.task.type === 'fix-ci' && selected.task.pickingCiRun"
          :key="`ci-${selected.task.id}`"
          :sources="ciSources(selected.project)"
          :project-name="selected.project.name"
          @pick="pickCiRuns(selected.task, $event)"
          @cancel="cancelPicker(selected.task)"
        />
        <PullRequestBrowser
          v-else-if="selected.task.type === 'review-pr' && selected.task.pickingPullRequest"
          :key="`pr-${selected.task.id}`"
          :sources="issueSources(selected.project)"
          :project-name="selected.project.name"
          @pick="pickPullRequest(selected.task, $event)"
          @cancel="cancelPicker(selected.task)"
        />
        <ChatView
          v-else
          role="main"
          :aria-label="t('chat.transcript')"
          :project="selected.project"
          :task="selected.task"
          :engaged="engageShown"
          v-model:draft="selected.task.draft"
          @pick="chooseType(selected.task, $event)"
          @free-text="startFreeText(selected.task, $event)"
          @emptied="emptiedPrompt(selected.task)"
          @edit-file="onShowTaskFiles(selected.task.id)"
          @send="sendPrompt(selected.task)"
          @progress="askProgress(selected.task)"
          @cancel-queued="cancelQueued(selected.task, $event)"
          @force-send="forceSend(selected.task, $event)"
          @release-queue="releaseQueue(selected.task)"
          @interrupt="interruptTask(selected.task)"
          @upload="uploadTask(selected.project, selected.task)"
          @archive="requestArchive(selected.task)"
          @engage="selected.task.engageOpen = !selected.task.engageOpen"
          @done="markDone(selected.task)"
          @cancel-done="cancelFinish(selected.task)"
          @resend="resendLastPrompt(selected.task)"
          @auto-fix="autoFixCi(selected.task)"
          @start-dev="startDevServer(selected.task)"
          @stop-dev="stopDevServer(selected.task)"
          @set-dev-command="setDevCommand(selected.project, $event)"
          @run="runCommand(selected.task)"
          @stop-run="stopRunCommand(selected.task)"
          @set-run-command="setRunCommand(selected.project, $event)"
          @decide="(item, mode) => respondApproval(selected!.task, item, mode)"
        />
      </template>
      <div v-else-if="projects.length === 0" class="detail blank" role="main" data-testid="no-projects">
        <img class="brand-icon" :src="`${baseUrl}favicon.png`" width="64" height="64" alt="">
        <h1 class="brand-name">Tuska</h1>
        <p class="empty">{{ t('app.noProjects') }}</p>
        <button class="add-project start" @click="projectDialog = 'new'">{{ t('app.addProject') }}</button>
        <p class="empty hint">{{ t('app.projectExplain') }}</p>
        <p class="disclaimer" data-testid="disclaimer">{{ t('app.disclaimer') }} <a href="https://code.claude.com/docs/en/sandbox-environments" target="_blank" rel="noopener noreferrer">{{ t('app.sandboxAdvice') }}</a></p>
        <p v-if="agentProblems[defaultHarness] || agentsOk[defaultHarness]" class="agent-status" :class="{ bad: agentProblems[defaultHarness] }" data-testid="agent-status">
          <template v-if="agentProblems[defaultHarness]">
            <span class="warn" aria-hidden="true">&#9650;</span>
            <span>{{ agentProblems[defaultHarness] === 'missing' ? t('app.agent.none') : t(`agent.signed-out.${defaultHarness}` as MessageKey) }}</span>
            <a v-if="agentProblems[defaultHarness] === 'missing'" :href="HARNESSES[defaultHarness].installUrl" target="_blank" rel="noopener noreferrer">{{ t('agent.install') }}</a>
            <button v-if="canSignIn(defaultHarness)" type="button" class="sign-in" @click="signIn">{{ t('agent.signIn') }}</button>
            <span v-if="canSignIn(defaultHarness) && signInError">{{ signInError }}</span>
          </template>
          <template v-else>
            <span class="ok" aria-hidden="true">&#10003;</span>
            <span>{{ t('app.agent.ok', { agent: harnessLabel(defaultHarness) }) }}</span>
          </template>
          <button class="cog" data-testid="agent-settings" :aria-label="t('app.agent.settings')" :title="t('app.agent.settings')" @click="openSettings('ai')"><CogIcon /></button>
        </p>
        <div class="first-run-ai">
          <label v-if="firstModels.length">{{ t('settings.ai.model') }}
            <select :value="firstAi.model" :aria-label="t('settings.ai.modelAria')" data-testid="first-run-model" @change="setDefaultAi(defaultHarness, 'model', ($event.target as HTMLSelectElement).value)">
              <option v-for="c in ['', ...firstModels]" :key="c" :value="c">{{ c === '' ? defaultModelLabel(defaultHarness) : c }}</option>
            </select>
          </label>
          <label v-if="firstEfforts.length">{{ t('settings.ai.effort') }}
            <select :value="firstAi.effort" :aria-label="t('settings.ai.effortAria')" data-testid="first-run-effort" @change="setDefaultAi(defaultHarness, 'effort', ($event.target as HTMLSelectElement).value)">
              <option v-for="c in ['', ...firstEfforts]" :key="c" :value="c">{{ c === '' ? defaultEffortLabel(defaultHarness) : c }}</option>
            </select>
          </label>
        </div>
        <div class="first-run-prefs">
          <select v-model="locale" :aria-label="t('settings.language.aria')">
            <option v-for="l in LOCALES" :key="l.code" :value="l.code">{{ l.name }}</option>
          </select>
          <div class="first-run-theme">
            <label><input v-model="theme" type="radio" name="first-theme" value="light"> {{ t('settings.light') }}</label>
            <label><input v-model="theme" type="radio" name="first-theme" value="dark"> {{ t('settings.dark') }}</label>
            <label><input v-model="theme" type="radio" name="first-theme" value="vdu"> {{ t('settings.vdu') }}</label>
          </div>
        </div>
      </div>
      <div v-else-if="!projects.some((p) => p.tasks.some((x) => !x.archived))" class="detail blank" role="main" data-testid="no-tasks">
        <template v-if="projects.length === 1">
          <p class="empty">{{ t('app.noTasks') }}</p>
          <button class="add-project start" @click="onAddTask(projects[0].id)">{{ newTaskLabel(projects[0]) }}</button>
          <p class="empty hint">{{ t('app.taskExplain') }}</p>
        </template>
        <p v-else class="empty">{{ t('app.noTasksMany') }}</p>
      </div>
      <div v-else class="detail blank" role="main"><p class="empty">{{ t('app.selectTask') }}</p></div>
      </template>
      <template #right>
        <EngagePane
          v-if="selected"
          :key="selected.task.id"
          :task="selected.task"
          :session="selected.task.engage"
          :past="selected.task.engagements ?? []"
          v-model:draft="selected.task.engageDraft"
          @finish="finishEngage(selected.task)"
          @resume="resumeEngage(selected.task, $event)"
          @send="sendEngage(selected.project, selected.task, $event)"
          @interrupt="selected.task.engage && interruptTask(selected.task.engage)"
          @close="selected.task.engageOpen = false"
        />
      </template>
      </SplitPane>
    </template>
  </SplitPane>
  <ArchiveDialog
    :open="!!archiveRequest"
    :task-name="archiveRequestTask ? taskLabel(archiveRequestTask) : ''"
    :state="archiveRequest?.state"
    :error="archiveRequest?.error"
    @confirm="confirmArchive($event)"
    @cancel="cancelArchive"
  />
  <SettingsDialog :open="settingsFor !== null" :project="settingsProject" :section="settingsSection" @close="settingsFor = null" @shortcuts="settingsFor = null; helpOpen = true" />
  <ShortcutHelp :open="helpOpen" @close="helpOpen = false" />
  <GitLabSignIn v-if="gitlabSignInFor" :base="gitlabSignInFor" @close="gitlabSignInFor = undefined" />
  <RemoveProjectDialog :open="!!removeRequestProject" :project-name="removeRequestProject?.name ?? ''" @confirm="confirmRemove" @cancel="removeRequest = null" />
  <ProjectDialog
    :open="projectDialog !== null"
    :existing-urls="projects.map((p) => p.gitUrl)"
    @save="onSaveProject"
    @cancel="projectDialog = null"
  />
</template>

<style>
:root {
  --bg: #fff; --fg: #1f2328; --fg-dim: #59636e; --on-accent: #fff; --border: #d0d7de;
  --bg-hover: #f3f4f6; --bg-selected: #dbeafe; --bg-local: #e6e8eb;
  --c-idle: #8c959f; --c-running: #0969da; --c-await: #bf8700; --c-await-text: #8c5e00; --c-error: #cf222e; --c-done: #1a7f37;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #0d1117; --fg: #e6edf3; --fg-dim: #8b949e; --on-accent: #0d1117; --border: #30363d;
  --bg-hover: #161b22; --bg-selected: #15263f; --bg-local: #262b33; --danger: #f85149;
  --c-idle: #6e7681; --c-running: #4493f8; --c-await: #d29922; --c-await-text: #d29922; --c-error: #f85149; --c-done: #3fb950;
}
html { font-size: 15.6px; } /* the one place the base font size is set; every other size is in rem */
html, body, #app { height: 100%; margin: 0; }
/* A banner, when there is one, takes its height from the panes below. */
#app { display: flex; flex-direction: column; }
#app > .split { flex: 1; min-height: 0; }
.cache-banner { flex: none; display: flex; align-items: center; justify-content: center; gap: 12px; padding: 6px 12px; background: var(--c-error); color: var(--on-accent); }
.cache-banner button { flex: none; font: inherit; padding: 2px 10px; color: inherit; background: none; border: 1px solid currentColor; border-radius: 4px; cursor: pointer; }
.cache-banner button:focus-visible { outline-color: var(--on-accent) !important; }
/* One visible keyboard focus ring everywhere. !important because several components reset buttons with `all: unset`,
   which would otherwise leave the focused control invisible. Mouse clicks don't trigger :focus-visible. */
:focus-visible { outline: 2px solid var(--c-running) !important; outline-offset: -2px; }
/* Text that is only for assistive technology. */
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
}
@media (forced-colors: active) {
  :focus-visible { outline-color: Highlight !important; }
}
.tooltip { position: fixed; z-index: 10000; max-width: 360px; padding: 8px 12px; border: 1px solid color-mix(in srgb, #b39ddb 45%, var(--border)); border-radius: 6px; background: color-mix(in srgb, #b39ddb 18%, var(--bg)); color: var(--fg); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25); font-size: 0.9rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; pointer-events: none; opacity: 0; transition: opacity 0.1s; }
.tooltip.visible { opacity: 1; }
body { font: 1rem system-ui, sans-serif; background: var(--bg); color: var(--fg); overflow: hidden; }
.add-project { display: block; margin: 11px 10px 10px; padding: 3px 10px; font: inherit; font-size: 0.846rem; color: var(--fg-dim); background: none; border: 1px solid var(--border); border-radius: 4px; cursor: pointer; }
.dogfood-note { margin: 0; padding: 6px 10px; border-top: 1px solid var(--border); font-size: 0.923rem; color: var(--fg-dim); white-space: pre-wrap; word-break: break-word; }
.dogfood-note.error { color: var(--c-error); }
.add-project:hover, .add-project:focus-visible { background: var(--bg-hover); color: var(--fg); }
.side { display: flex; flex-direction: column; height: 100%; }
.side-list { flex: 1; min-height: 0; overflow: auto; }
.side-foot { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; border-top: 1px solid var(--border); }
.side-foot .dogfood-status { margin-left: auto; font-size: 0.846rem; color: var(--fg-dim); white-space: nowrap; }
.side-foot .dogfood-status + .dogfood { margin-left: 8px; }
.side-foot .dogfood { margin-left: auto; font: inherit; padding: 4px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.side-foot .dogfood:hover:not(:disabled) { border-color: var(--c-running); }
.cog { display: inline-flex; padding: 4px; border: 0; border-radius: 4px; background: transparent; color: var(--fg-dim); cursor: pointer; }
.cog:hover { background: var(--bg-hover); color: var(--fg); }
.detail { padding: 16px 20px; }
.empty { color: var(--fg-dim); }
.blank { height: 100%; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; color: var(--fg); }
.blank .empty { color: var(--fg); }
.brand-name { margin: 8px 0 20px; font-size: 2.2rem; font-weight: 600; }
.brand-icon { display: block; }
.agent-status { display: flex; align-items: center; gap: 8px; margin: 16px 0 0; color: var(--fg); }
.sign-in { padding: 2px 10px; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--fg); font: inherit; cursor: pointer; }
.sign-in:hover { background: var(--bg-hover); }
.agent-status .warn { color: #d33; }
.agent-status .ok { color: #2a9d4a; }
.first-run-prefs { display: flex; flex-direction: column; align-items: center; gap: 10px; margin-top: 24px; color: var(--fg); }
.first-run-prefs select { font: inherit; }
.first-run-theme { display: flex; gap: 12px; }
.first-run-ai { display: flex; justify-content: center; gap: 16px; margin-top: 10px; color: var(--fg); }
.first-run-ai select { font: inherit; }
.first-run-ai label { display: flex; align-items: center; gap: 6px; }
.empty.hint { max-width: 36em; }
.disclaimer { max-width: 25em; margin: 12px 0 0; font-size: 0.846rem; color: var(--fg-dim); text-align: center; }
.add-project.start { margin: 8px 0 0; padding: 5px 14px; color: var(--on-accent); background: var(--c-running); border-color: var(--c-running); }
.add-project.start:hover, .add-project.start:focus-visible { color: var(--on-accent); background: var(--c-running); filter: brightness(1.12); }
</style>
