<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { Project, Task } from '../model/types'
import ContextMenu, { type MenuItem } from './ContextMenu.vue'
import { t } from '../i18n'
const tr = t // the task list's `v-for="t in …"` shadows `t` in the template
import { isBusy } from '../model/taskState'
import { hasStatus, projectStats } from '../model/store'
import { renameTask, taskLabel } from '../model/taskLabel'
import CogIcon from './CogIcon.vue'
import ExternalLinkIcon from './ExternalLinkIcon.vue'
import { githubWebUrl } from '../model/git'
import SearchIcon from './SearchIcon.vue'
import ProjectStatus from './ProjectStatus.vue'
import TaskRow from './TaskRow.vue'
import { newTaskLabel } from '../model/newTaskLabel'
import { moveTask } from '../model/taskOrder'
import { moveProject } from '../model/projectOrder'
import { readStringSetPref, writeJsonPref } from '../model/uiPrefs'

const props = defineProps<{ projects: Project[]; selectedId?: string }>()
const emit = defineEmits<{
  select: [taskId: string]
  'add-task': [projectId: string]
  archive: [task: Task]
  unarchive: [task: Task]
  'remove-project': [projectId: string]
  'show-files': [projectId: string]
  'show-task-files': [taskId: string]
  'show-history': [projectId: string]
  'show-task-history': [taskId: string]
  'project-settings': [projectId: string]
  'project-search': [projectId: string]
}>()

// Which projects are folded is remembered across restarts (ids of deleted projects are harmless and never match).
const COLLAPSED_KEY = 'tuska.collapsedProjects'
const collapsed = ref(readStringSetPref(COLLAPSED_KEY))
watch(collapsed, (s) => writeJsonPref(COLLAPSED_KEY, [...s]))
const archivedOpen = ref(new Set<string>())
const flip = (set: Set<string>, id: string) => {
  const s = new Set(set)
  s.has(id) ? s.delete(id) : s.add(id)
  return s
}
const toggleProject = (id: string) => (collapsed.value = flip(collapsed.value, id))
const toggleArchived = (id: string) => (archivedOpen.value = flip(archivedOpen.value, id))

// Choosing a task from elsewhere (project search) must show it: open its project, and the archived section if needed.
watch(() => props.selectedId, (id) => {
  const p = props.projects.find((x) => x.tasks.some((tk) => tk.id === id))
  if (!p) return
  if (collapsed.value.has(p.id)) collapsed.value = flip(collapsed.value, p.id)
  if (p.tasks.find((tk) => tk.id === id)?.archived && !archivedOpen.value.has(p.id)) archivedOpen.value = flip(archivedOpen.value, p.id)
})

const active = (p: Project) => p.tasks.filter((t) => !t.archived)
const archived = (p: Project) => p.tasks.filter((t) => t.archived)

// Inline rename
const renaming = ref<{ id: string; value: string }>()
const renameInput = ref<HTMLInputElement[] | HTMLInputElement>()
function startRename(task: Task) {
  renaming.value = { id: task.id, value: taskLabel(task) }
  void nextTick(() => {
    const el = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
    el?.focus()
    el?.select()
  })
}
function commitRename(task: Task) {
  if (!renaming.value || renaming.value.id !== task.id) return
  // Leaving the text as shown must not turn the AI title into a permanent manual one.
  if (renaming.value.value !== taskLabel(task)) renameTask(task, renaming.value.value)
  renaming.value = undefined
}

// Drag to reorder (active tasks within one project). Native drag only starts after the pointer moves, so plain clicks and the right-click menu are unaffected.
const drag = ref<{ projectId: string; taskId: string }>()
const dropAt = ref<{ taskId: string; after: boolean }>()
function onDragStart(e: DragEvent, p: Project, task: Task) {
  drag.value = { projectId: p.id, taskId: task.id }
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', task.id)
  }
}
function onDragOver(e: DragEvent, p: Project, task: Task) {
  if (!drag.value || drag.value.projectId !== p.id) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dropAt.value = { taskId: task.id, after: e.clientY > r.top + r.height / 2 }
}
function onDrop(e: DragEvent, p: Project) {
  if (!drag.value || drag.value.projectId !== p.id || !dropAt.value) return
  e.preventDefault()
  moveTask(p, drag.value.taskId, dropAt.value.taskId, dropAt.value.after)
  endDrag()
}
function endDrag() {
  drag.value = undefined
  dropAt.value = undefined
}

// Drag project headers to reorder projects. Projects can only land between other projects (or at either end), never inside a task list.
const projectDrag = ref<string>()
const projectDropAt = ref<{ projectId: string; after: boolean }>()
function onProjectDragStart(e: DragEvent, p: Project) {
  projectDrag.value = p.id
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', p.id)
  }
}
function onProjectDragOver(e: DragEvent, p: Project) {
  if (!projectDrag.value) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  projectDropAt.value = { projectId: p.id, after: e.clientY > r.top + r.height / 2 }
}
function onProjectDrop(e: DragEvent) {
  if (!projectDrag.value || !projectDropAt.value) return
  e.preventDefault()
  moveProject(props.projects, projectDrag.value, projectDropAt.value.projectId, projectDropAt.value.after)
  endProjectDrag()
}
function endProjectDrag() {
  projectDrag.value = undefined
  projectDropAt.value = undefined
}

// Right-click menu, which the keyboard opens with Shift+F10 or the Menu key, at the focused row.
function keyMenu(e: KeyboardEvent, open: (at: { clientX: number; clientY: number }) => void) {
  const arrow = e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.target as HTMLElement).tagName === 'BUTTON' && !(e.target as HTMLElement).classList.contains('new-task')
  if (!(arrow || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return
  if ((e.target as HTMLElement).tagName === 'INPUT') return
  e.preventDefault()
  const r = (e.target as HTMLElement).getBoundingClientRect()
  open({ clientX: r.left + 16, clientY: r.bottom })
}
const menu = ref<{ x: number; y: number; items: MenuItem[] }>()
function openMenu(e: { clientX: number; clientY: number }, task: Task) {
  const items: MenuItem[] = task.archived
    ? [{ label: t('menu.rename'), onSelect: () => startRename(task) }, { label: t('menu.unarchive'), onSelect: () => emit('unarchive', task) }]
    : [{ label: t('project.files'), onSelect: () => emit('show-task-files', task.id) }, { label: t('project.history'), onSelect: () => emit('show-task-history', task.id) }, { label: t('menu.rename'), onSelect: () => startRename(task) }, {
        label: t('menu.archive'),
        disabled: isBusy(task) && task.checkout?.state !== 'cloning',
        title: isBusy(task) && task.checkout?.state !== 'cloning' ? t('menu.archive.wait') : undefined,
        onSelect: () => emit('archive', task),
      }]
  menu.value = { x: e.clientX, y: e.clientY, items }
}
function openProjectMenu(e: { clientX: number; clientY: number }, p: Project) {
  menu.value = { x: e.clientX, y: e.clientY, items: [{ label: t('menu.newTask'), onSelect: () => emit('add-task', p.id) }, { label: t('project.files'), onSelect: () => emit('show-files', p.id) }, { label: t('project.history'), onSelect: () => emit('show-history', p.id) }, { label: t('project.search'), onSelect: () => emit('project-search', p.id) }, { label: t('project.settings'), onSelect: () => emit('project-settings', p.id) }, { label: t('menu.removeProject'), onSelect: () => emit('remove-project', p.id) }] }
}
</script>

<template>
  <nav class="task-list" :aria-label="t('nav.tasks')">
    <section
      v-for="p in projects"
      :key="p.id"
      :class="{
        folded: collapsed.has(p.id),
        'project-dragging': projectDrag === p.id,
        'drop-before': projectDropAt?.projectId === p.id && !projectDropAt.after && projectDrag !== p.id,
        'drop-after': projectDropAt?.projectId === p.id && projectDropAt.after && projectDrag !== p.id,
      }"
      @dragover="onProjectDragOver($event, p)"
      @drop="onProjectDrop"
    >
      <div class="project-row" draggable="true" @dragstart.self="onProjectDragStart($event, p)" @dragend="endProjectDrag" @contextmenu.prevent="openProjectMenu($event, p)" @keydown="keyMenu($event, (at) => openProjectMenu(at, p))">
        <button class="project" :title="p.gitUrl" @click="toggleProject(p.id)" :aria-expanded="!collapsed.has(p.id)">
          <span class="chevron" :class="{ closed: collapsed.has(p.id) }">▾</span>
          {{ p.name }}
        </button>
        <a v-if="githubWebUrl(p.gitUrl)" class="add-task web" data-testid="project-web-link" :href="githubWebUrl(p.gitUrl)" target="_blank" rel="noopener noreferrer" :title="tr('project.web')" :aria-label="tr('project.web.aria', { project: p.name })"><ExternalLinkIcon /></a>
        <!-- The rest of the row still collapses the project; the name button is the one for keyboards. -->
        <span class="spacer" aria-hidden="true" @click="toggleProject(p.id)"></span>
        <button class="add-task search" data-testid="project-search-button" :title="t('project.search')" :aria-label="t('project.search.aria', { project: p.name })" @click="emit('project-search', p.id)"><SearchIcon /></button>
        <button class="add-task" :title="t('project.settings')" :aria-label="t('project.settings.aria', { project: p.name })" @click="emit('project-settings', p.id)"><CogIcon /></button>
      </div>
      <ProjectStatus v-if="!collapsed.has(p.id)" :stats="projectStats[p.id]" :supported="hasStatus(p)" />
      <ul v-show="!collapsed.has(p.id)">
        <li
          v-for="t in active(p)"
          :key="t.id"
          :draggable="renaming?.id !== t.id"
          :class="{
            dragging: drag?.taskId === t.id,
            'drop-before': dropAt?.taskId === t.id && !dropAt.after && drag?.taskId !== t.id,
            'drop-after': dropAt?.taskId === t.id && dropAt.after && drag?.taskId !== t.id,
          }"
          @contextmenu.prevent="openMenu($event, t)"
          @keydown="keyMenu($event, (at) => openMenu(at, t))"
          @dragstart="onDragStart($event, p, t)"
          @dragover="onDragOver($event, p, t)"
          @drop="onDrop($event, p)"
          @dragend="endDrag"
        >
          <input
            v-if="renaming?.id === t.id"
            ref="renameInput"
            v-model="renaming.value"
            class="rename"
            :aria-label="tr('task.name')"
            :placeholder="tr('task.name.placeholder')"
            @keydown.enter.prevent="commitRename(t)"
            @keydown.esc.prevent="renaming = undefined"
            @blur="commitRename(t)"
          />
          <TaskRow v-else :task="t" :selected="t.id === selectedId" @click="emit('select', t.id)" />
        </li>
        <li class="new-task-item">
          <button class="new-task" :title="tr('app.taskExplain')" @click="emit('add-task', p.id)">{{ newTaskLabel(p) }}</button>
        </li>
        <li v-if="archived(p).length" class="archived-section">
          <button class="archived-head" :aria-expanded="archivedOpen.has(p.id)" @click="toggleArchived(p.id)">
            <span class="chevron" :class="{ closed: !archivedOpen.has(p.id) }">▾</span>
            {{ tr('task.archived', { n: archived(p).length }) }}
          </button>
          <ul v-show="archivedOpen.has(p.id)">
            <li v-for="t in archived(p)" :key="t.id" @contextmenu.prevent="openMenu($event, t)" @keydown="keyMenu($event, (at) => openMenu(at, t))">
              <input
            v-if="renaming?.id === t.id"
            ref="renameInput"
            v-model="renaming.value"
            class="rename"
            :aria-label="tr('task.name')"
            :placeholder="tr('task.name.placeholder')"
            @keydown.enter.prevent="commitRename(t)"
            @keydown.esc.prevent="renaming = undefined"
            @blur="commitRename(t)"
          />
          <TaskRow v-else :task="t" :selected="t.id === selectedId" @click="emit('select', t.id)" />
            </li>
          </ul>
        </li>
      </ul>
    </section>
    <ContextMenu v-if="menu" :items="menu.items" :x="menu.x" :y="menu.y" @close="menu = undefined" />
  </nav>
</template>

<style scoped>
.task-list { padding: 6px 0; user-select: none; }
ul { list-style: none; margin: 0; padding: 0; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; cursor: pointer; }
section + section { margin-top: 15px; }
section.folded + section.folded { margin-top: 2px; }
.project-row { display: flex; align-items: center; }
.project-row:hover { background: var(--bg-hover); }
.project { width: auto; min-width: 0; padding: 6px 4px 6px 10px; font-weight: 600; font-size: 0.923rem; text-transform: uppercase; letter-spacing: .04em; color: var(--fg-dim); }
.add-task { width: 24px; height: 24px; margin-right: 8px; flex: none; justify-content: center; border-radius: 4px; font-size: 1.231rem; color: color-mix(in srgb, var(--fg-dim) 55%, var(--bg)); }
:root:is([data-theme='dark'], [data-theme='vdu']) .add-task { color: color-mix(in srgb, var(--fg-dim) 70%, var(--bg)); }
.project-row:hover .add-task { color: var(--fg-dim); }
.project-row .add-task:focus-visible { color: var(--fg); }
.spacer { flex: 1; align-self: stretch; cursor: pointer; }
.add-task.search { margin-right: 2px; }
.add-task.web { display: flex; align-items: center; margin-right: 0; }
.add-task.web svg { width: 15px; height: 15px; }
.project-row .add-task:hover { background: var(--border); color: var(--fg); }
.new-task-item { padding: 4px 10px 4px 30px; }
.new-task { width: auto; padding: 3px 10px; font-size: 0.846rem; color: var(--fg-dim); border: 1px solid var(--border); border-radius: 4px; }
.new-task:hover, .new-task:focus-visible { background: var(--bg-hover); color: var(--fg); }
.chevron { display: inline-block; width: 10px; transition: transform .12s; }
.chevron.closed { transform: rotate(-90deg); }
.archived-head { padding: 4px 10px 4px 30px; font-size: 0.923rem; color: var(--fg-dim); }
.archived-head:hover { background: var(--bg-hover); }
.dragging, .project-dragging { opacity: .5; }
.drop-before { box-shadow: inset 0 2px 0 var(--fg-dim); }
.drop-after { box-shadow: inset 0 -2px 0 var(--fg-dim); }
.rename { box-sizing: border-box; width: calc(100% - 20px); margin: 2px 10px; padding: 3px 6px; font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--border); border-radius: 4px; user-select: text; }
</style>
