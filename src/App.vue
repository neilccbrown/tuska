<script setup lang="ts">
import { computed, ref } from 'vue'
import ArchiveDialog from './components/ArchiveDialog.vue'
import ChatView from './components/ChatView.vue'
import ProjectDialog from './components/ProjectDialog.vue'
import SplitPane from './components/SplitPane.vue'
import TaskList from './components/TaskList.vue'
import TaskTypePicker from './components/TaskTypePicker.vue'
import UsageMeter from './components/UsageMeter.vue'
import { taskLabel } from './model/taskLabel'
import {
  addProject, addTask, archiveRequest, archiveRequestTask, cancelArchive, chooseType, confirmArchive,
  projects, requestArchive, respondApproval, resendLastPrompt, selected, selectedId, sendPrompt, unarchive, updateProject,
} from './model/store'

/** null = closed; 'new' = adding; otherwise the id of the project being edited. */
const projectDialog = ref<'new' | string | null>(null)
const editedProject = computed(() => projects.value.find((p) => p.id === projectDialog.value))

function onSaveProject(gitUrl: string, upstreamUrl: string | undefined) {
  if (editedProject.value) updateProject(editedProject.value.id, gitUrl, upstreamUrl)
  else addProject(gitUrl, upstreamUrl)
  projectDialog.value = null
}
</script>

<template>
  <SplitPane>
    <template #left>
      <div class="toolbar">
        <button @click="projectDialog = 'new'">+ New project</button>
      </div>
      <UsageMeter />
      <TaskList :projects="projects" :selected-id="selectedId" @select="selectedId = $event" @add-task="addTask" @archive="requestArchive" @unarchive="unarchive" @edit-project="projectDialog = $event" />
    </template>
    <template #right>
      <template v-if="selected">
        <ChatView
          v-if="selected.task.type"
          :project="selected.project"
          :task="selected.task"
          v-model:draft="selected.task.draft"
          @send="sendPrompt(selected.task)"
          @resend="resendLastPrompt(selected.task)"
          @decide="(item, mode) => respondApproval(selected!.task, item, mode)"
        />
        <div v-else class="detail">
          <h2>{{ selected.project.name }} / {{ selected.task.name }}</h2>
          <p class="empty">{{ selected.project.gitUrl }}</p>
          <TaskTypePicker @pick="chooseType(selected.task, $event)" />
        </div>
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
  <ProjectDialog
    :open="projectDialog !== null"
    :editing="editedProject && { gitUrl: editedProject.gitUrl, upstreamUrl: editedProject.upstreamUrl }"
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
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117; --fg: #e6edf3; --fg-dim: #8b949e; --border: #30363d;
    --bg-hover: #161b22; --bg-selected: #1f3a5f;
    --c-idle: #6e7681; --c-running: #4493f8; --c-await: #d29922; --c-error: #f85149; --c-done: #3fb950;
  }
}
html, body, #app { height: 100%; margin: 0; }
body { font: 13px system-ui, sans-serif; background: var(--bg); color: var(--fg); overflow: hidden; }
.toolbar { padding: 8px 10px; border-bottom: 1px solid var(--border); }
.toolbar button { font: inherit; padding: 4px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.toolbar button:hover { border-color: var(--c-running); }
.detail { padding: 16px 20px; }
.empty { color: var(--fg-dim); }
</style>
