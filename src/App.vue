<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ArchiveDialog from './components/ArchiveDialog.vue'
import ChatView from './components/ChatView.vue'
import FileBrowser, { type FileViewState } from './components/FileBrowser.vue'
import IssueBrowser from './components/IssueBrowser.vue'
import ProjectDialog from './components/ProjectDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import SplitPane from './components/SplitPane.vue'
import TaskList from './components/TaskList.vue'
import UsageMeter from './components/UsageMeter.vue'
import { t } from './i18n'
import { leaveFile } from './model/fileEditing'
import { busyAgentCount, dogfoodEnabled, dogfoodState, dogfoodStatus, dogfoodUpdate, initDogfood } from './model/dogfood'
import { taskLabel } from './model/taskLabel'
import {
  addProject, addTask, archiveRequest, archiveRequestTask, cancelArchive, chooseType, startFreeText, confirmArchive, pickIssue, cancelIssuePicker,
  projects, askProgress, interruptTask, requestArchive, respondApproval, resendLastPrompt, selected, selectedId, sendPrompt, uploadTask, explainTask, dismissExplain, markDone, cancelFinish, setDevCommand, startDevServer, stopDevServer, unarchive, updateProject,
} from './model/store'

/** Where to look for tickets: the upstream repo first (forks usually have no issues of their own), then origin. */
const issueSources = (p: { gitUrl: string; upstreamUrl?: string }) =>
  p.upstreamUrl && p.upstreamUrl !== p.gitUrl
    ? [{ label: 'Upstream', url: p.upstreamUrl }, { label: 'Origin', url: p.gitUrl }]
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

const projectDialog = ref<'new' | string | null>(null)
const settingsOpen = ref(false)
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
const filesProject = computed(() => projects.value.find((p) => p.id === filesTarget.value?.projectId))
const filesTask = computed(() => filesProject.value?.tasks.find((t) => t.id === filesTarget.value?.taskId))

async function onSelect(id: string) {
  if (!await leaveFile()) return
  selectedId.value = id
  const projectId = projects.value.find((p) => p.tasks.some((t) => t.id === id))?.id
  const remembered = taskFiles.get(id)
  filesTarget.value = remembered && projectId ? { projectId, taskId: id, path: remembered.path } : null
}
async function onAddTask(projectId: string) {
  if (await leaveFile()) addTask(projectId)
}
async function onShowFiles(projectId: string) {
  if (await leaveFile()) filesTarget.value = { projectId }
}
async function onShowTaskFiles(taskId: string) {
  const project = projects.value.find((p) => p.tasks.some((t) => t.id === taskId))
  if (!project || !await leaveFile()) return
  selectedId.value = taskId
  showTaskFiles(project.id, taskId, taskFiles.get(taskId)?.path)
}
/** Edit on a file of the shared repository: a new task (with its own checkout) opens that file for editing. */
function onEditFile(path: string, line?: number) {
  const projectId = filesTarget.value?.projectId
  if (!projectId) return
  addTask(projectId) // selects the new task
  if (selectedId.value) showTaskFiles(projectId, selectedId.value, path, line)
}
const editedProject = computed(() => projects.value.find((p) => p.id === projectDialog.value))

watch(selectedId, (id) => { if (filesTarget.value && filesTarget.value.taskId !== id) filesTarget.value = null }) // selecting another task leaves the file view

onMounted(initDogfood)

function onDogfood() {
  const busy = busyAgentCount()
  if (busy && !window.confirm(`${busy === 1 ? 'An agent is' : `${busy} agents are`} still working, and restarting will stop ${busy === 1 ? 'it' : 'them'}. You can resume ${busy === 1 ? 'its' : 'their'} session afterwards, but the current turn will be lost. Update and restart anyway?`)) return
  void dogfoodUpdate()
}

function onSaveProject(gitUrl: string, upstreamUrl: string | undefined, devCommand: string, contributeCommand: string) {
  if (editedProject.value) updateProject(editedProject.value.id, gitUrl, upstreamUrl, devCommand, contributeCommand)
  else addProject(gitUrl, upstreamUrl, devCommand, contributeCommand)
  projectDialog.value = null
}
</script>

<template>
  <SplitPane>
    <template #left>
      <div class="side">
      <div class="toolbar">
        <button @click="projectDialog = 'new'">{{ t('project.new') }}</button>
      </div>
      <UsageMeter />
      <div class="side-list">
      <TaskList :projects="projects" :selected-id="selectedId" @select="onSelect" @add-task="onAddTask" @archive="requestArchive" @unarchive="unarchive" @edit-project="projectDialog = $event" @show-files="onShowFiles" @show-task-files="onShowTaskFiles" />
      </div>
      <p v-if="dogfoodState.message" class="dogfood-note" :class="{ error: dogfoodState.phase === 'error' }" role="status">{{ dogfoodState.message }}</p>
      <div class="side-foot">
        <button class="cog" :aria-label="t('settings.open')" :title="t('settings.open')" @click="settingsOpen = true">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0a1 1 0 0 1 1 1v.6a5.5 5.5 0 0 1 1.4.6l.4-.4a1 1 0 0 1 1.4 0l.8.8a1 1 0 0 1 0 1.4l-.4.4c.3.4.5.9.6 1.4h.6a1 1 0 0 1 1 1v1.2a1 1 0 0 1-1 1h-.6a5.5 5.5 0 0 1-.6 1.4l.4.4a1 1 0 0 1 0 1.4l-.8.8a1 1 0 0 1-1.4 0l-.4-.4a5.5 5.5 0 0 1-1.4.6v.6a1 1 0 0 1-1 1H6.8a1 1 0 0 1-1-1v-.6a5.5 5.5 0 0 1-1.4-.6l-.4.4a1 1 0 0 1-1.4 0l-.8-.8a1 1 0 0 1 0-1.4l.4-.4a5.5 5.5 0 0 1-.6-1.4H1a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h.6c.1-.5.3-1 .6-1.4l-.4-.4a1 1 0 0 1 0-1.4l.8-.8a1 1 0 0 1 1.4 0l.4.4c.4-.3.9-.5 1.4-.6V1a1 1 0 0 1 1-1zm-.6 5.2a2.4 2.4 0 1 0 1.2 0z" fill-rule="evenodd" transform="translate(.4 0)"/></svg>
        </button>
        <span v-if="dogfoodEnabled && dogfoodStatus" class="dogfood-status" :title="`Last updated ${new Date(dogfoodStatus.updatedAt).toLocaleString()}`">Updated {{ formatUpdated(dogfoodStatus.updatedAt) }}<template v-if="dogfoodStatus.behind"> ({{ dogfoodStatus.behind }} behind)</template></span>
        <button v-if="dogfoodEnabled" class="dogfood" title="git pull, then restart the app" :disabled="dogfoodState.phase === 'working' || dogfoodState.phase === 'restarting'" @click="onDogfood">Dogfood</button>
      </div>
      </div>
    </template>
    <template #right>
      <FileBrowser
        v-if="filesProject"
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
          @cancel="cancelIssuePicker(selected.task)"
        />
        <ChatView
          v-else
          :project="selected.project"
          :task="selected.task"
          v-model:draft="selected.task.draft"
          @pick="chooseType(selected.task, $event)"
          @free-text="startFreeText(selected.task, $event)"
          @edit-file="onShowTaskFiles(selected.task.id)"
          @send="sendPrompt(selected.task)"
          @progress="askProgress(selected.task)"
          @interrupt="interruptTask(selected.task)"
          @upload="uploadTask(selected.project, selected.task)"
          @explain="explainTask(selected.project, selected.task)"
          @dismiss-explain="dismissExplain(selected.task)"
          @done="markDone(selected.task)"
          @cancel-done="cancelFinish(selected.task)"
          @resend="resendLastPrompt(selected.task)"
          @start-dev="startDevServer(selected.task)"
          @stop-dev="stopDevServer(selected.task)"
          @set-dev-command="setDevCommand(selected.project, $event)"
          @decide="(item, mode) => respondApproval(selected!.task, item, mode)"
        />
      </template>
      <div v-else class="detail"><p class="empty">Select a task</p></div>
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
  <SettingsDialog :open="settingsOpen" :project="selected?.project" @close="settingsOpen = false" />
  <ProjectDialog
    :open="projectDialog !== null"
    :editing="editedProject && { gitUrl: editedProject.gitUrl, upstreamUrl: editedProject.upstreamUrl, devCommand: editedProject.devCommand, contributeCommand: editedProject.prompts?.upload }"
    :existing-urls="projects.filter((p) => p.id !== editedProject?.id).map((p) => p.gitUrl)"
    @save="onSaveProject"
    @cancel="projectDialog = null"
  />
</template>

<style>
:root {
  --bg: #fff; --fg: #1f2328; --fg-dim: #656d76; --border: #d0d7de;
  --bg-hover: #f3f4f6; --bg-selected: #dbeafe;
  --c-idle: #8c959f; --c-running: #0969da; --c-await: #bf8700; --c-error: #cf222e; --c-done: #1a7f37;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #0d1117; --fg: #e6edf3; --fg-dim: #8b949e; --border: #30363d;
  --bg-hover: #161b22; --bg-selected: #1f3a5f;
  --c-idle: #6e7681; --c-running: #4493f8; --c-await: #d29922; --c-error: #f85149; --c-done: #3fb950;
}
html { font-size: 15.6px; } /* the one place the base font size is set; every other size is in rem */
html, body, #app { height: 100%; margin: 0; }
.tooltip { position: fixed; z-index: 10000; max-width: 360px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25); font-size: 1rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; pointer-events: none; opacity: 0; transition: opacity 0.1s; }
.tooltip.visible { opacity: 1; }
body { font: 1rem system-ui, sans-serif; background: var(--bg); color: var(--fg); overflow: hidden; }
.toolbar { padding: 8px 10px; border-bottom: 1px solid var(--border); }
.toolbar button { font: inherit; padding: 4px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.dogfood-note { margin: 0; padding: 6px 10px; border-top: 1px solid var(--border); font-size: 0.923rem; color: var(--fg-dim); white-space: pre-wrap; word-break: break-word; }
.dogfood-note.error { color: var(--c-error); }
.toolbar button:hover { border-color: var(--c-running); }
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
</style>
