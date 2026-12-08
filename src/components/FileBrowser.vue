<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { setLeaveSaver, unsavedFile } from '../model/fileEditing'
import { ancestors, likelyBinary, matchFileNames, treeRows } from '../model/fileTree'
import { noteManualEdit } from '../model/store'
import { taskLabel } from '../model/taskLabel'
import type { Project, Task } from '../model/types'
import { platform, type ContentSearchResult, type FileRead } from '../platform'
import CodeEditor from './CodeEditor.vue'

/**
 * Browses the files of a project's shared repository (read-only; opening a file offers Edit, which starts a task), or,
 * when given a task, the files of that task's own checkout, where an opened file is editable straight away.
 */
export interface FileViewState { path?: string; open: string[]; scroll: number; treeWidth: number | null }
const props = defineProps<{ project: Project; task?: Task; initialPath?: string; initialLine?: number; initialState?: FileViewState }>()
const emit = defineEmits<{ close: []; edit: [path: string, line?: number]; state: [taskId: string, state: FileViewState] }>()

const MIN_CONTENT_QUERY = 2
const MAX_NAMES = 500

/** Where the task's files are, once its checkout has been cloned. */
const cwd = computed(() => (props.task?.checkout && 'path' in props.task.checkout ? props.task.checkout.path : undefined))
const checkoutError = computed(() => (props.task?.checkout?.state === 'error' ? props.task.checkout.error : props.task?.checkout?.state === 'removed' ? t('files.removed') : ''))
const waiting = computed(() => !!props.task && !cwd.value && !checkoutError.value)
const readOnly = computed(() => !props.task)

const files = ref<string[]>([])
const loading = ref(true)
const error = ref('')
const open = ref(new Set<string>(props.initialState?.open))
const selectedPath = ref('')
const rows = computed(() => treeRows(files.value, open.value))
/** Files that turned out not to be shown as text (binary or too large), found when they were opened. */
const notText = ref(new Set<string>())
const isText = (path: string, name: string) => !likelyBinary(name) && !notText.value.has(path)

function toggle(path: string) {
  const s = new Set(open.value)
  s.has(path) ? s.delete(path) : s.add(path)
  open.value = s
}

// ---- Search: file names are matched here, instantly; contents by the backend (git grep), which takes longer.
const query = ref('')
const matchCase = ref(false)
const searching = computed(() => query.value !== '')
const nameMatches = computed(() => matchFileNames(files.value, query.value, matchCase.value))
const content = ref<ContentSearchResult>()
const contentBusy = ref(false)
const contentError = ref('')

/** The content matches grouped by file, in the order git found them. */
const contentGroups = computed(() => {
  const groups: { path: string; lines: { line: number; text: string }[] }[] = []
  for (const m of content.value?.matches ?? []) {
    let g = groups[groups.length - 1]
    if (g?.path !== m.path) groups.push((g = { path: m.path, lines: [] }))
    g.lines.push({ line: m.line, text: m.text })
  }
  return groups
})

let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
async function searchContent() {
  const mine = ++generation
  const q = query.value
  content.value = undefined
  contentError.value = ''
  contentBusy.value = false
  if (q.length < MIN_CONTENT_QUERY || loading.value || error.value) return
  contentBusy.value = true
  try {
    const r = cwd.value
      ? await platform.searchCheckoutContent({ cwd: cwd.value, query: q, matchCase: matchCase.value })
      : await platform.searchProjectContent({ gitUrl: props.project.gitUrl, query: q, matchCase: matchCase.value })
    if (mine === generation) content.value = r
  } catch (e: any) {
    if (mine === generation) contentError.value = String(e?.message ?? e)
  } finally {
    if (mine === generation) contentBusy.value = false
  }
}
watch([query, matchCase], () => {
  clearTimeout(timer)
  generation++ // an answer to an older query is no longer wanted
  content.value = undefined
  contentError.value = ''
  contentBusy.value = query.value.length >= MIN_CONTENT_QUERY
  timer = setTimeout(searchContent, 400)
})

/** Shows a file in the tree: opens its folders, highlights it and scrolls to it. */
async function reveal(path: string) {
  const s = new Set(open.value)
  for (const a of ancestors(path)) s.add(a)
  open.value = s
  selectedPath.value = path
  await nextTick()
  for (const el of document.querySelectorAll<HTMLElement>('.tree [data-path]')) if (el.dataset.path === path) el.scrollIntoView({ block: 'nearest' })
}

// ---- The open file
const openPath = ref('')
/** Hands the open file to the system's default program, after a warning (the file may be untrusted). */
async function openExternal() {
  if (!cwd.value || !window.confirm(t('files.openExternalWarn', { path: openPath.value }))) return
  try { await platform.openCheckoutFile({ cwd: cwd.value, path: openPath.value }) } catch (e) { fileError.value = e instanceof Error ? e.message : String(e) }
}
const openLine = ref<number>()
/** The editor scroll position to restore the first time the remembered file is shown. */
const restoreScroll = ref<number | undefined>(props.initialState?.scroll)
const file = ref<FileRead>()
const fileLoading = ref(false)
const fileError = ref('')
const version = ref('')
const dirty = ref(false)
const saving = ref(false)
const saved = ref(false)
const saveError = ref('')
const conflict = ref(false)
const editorKey = ref(0)

const treeWidth = ref<number | null>(props.initialState?.treeWidth ?? null)
const bodyEl = ref<HTMLElement>()
const resizing = ref(false)
const MIN_PANE = 120
function clampTree(w: number) {
  const total = bodyEl.value?.getBoundingClientRect().width ?? 0
  return Math.max(MIN_PANE, total ? Math.min(w, total - MIN_PANE) : w)
}
function onSplitDown(e: PointerEvent) {
  resizing.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onSplitMove(e: PointerEvent) {
  if (!resizing.value || !bodyEl.value) return
  treeWidth.value = clampTree(e.clientX - bodyEl.value.getBoundingClientRect().left)
}
function onSplitUp() { resizing.value = false }
function onSplitKey(e: KeyboardEvent) {
  if (!bodyEl.value) return
  const cur = treeWidth.value ?? (bodyEl.value.getBoundingClientRect().width * 0.3)
  if (e.key === 'ArrowLeft') treeWidth.value = clampTree(cur - 20)
  else if (e.key === 'ArrowRight') treeWidth.value = clampTree(cur + 20)
}
const editor = ref<InstanceType<typeof CodeEditor>>()
let fileGeneration = 0

/** Opens a file in the viewer (asking first if the one open has unsaved edits). */
async function openFile(path: string, line?: number) {
  if (dirty.value && path !== openPath.value && !window.confirm(t('files.discard', { path: openPath.value }))) return
  void reveal(path)
  if (path !== props.initialPath) restoreScroll.value = undefined
  openPath.value = path
  openLine.value = line
  if (path !== props.initialPath) lastScroll = 0
  await loadFile()
}
async function loadFile() {
  const mine = ++fileGeneration
  const path = openPath.value
  file.value = undefined
  fileError.value = ''
  fileLoading.value = true
  dirty.value = false; saved.value = false; saveError.value = ''; conflict.value = false
  try {
    const r = cwd.value
      ? await platform.readCheckoutFile({ cwd: cwd.value, path })
      : await platform.readProjectFile({ gitUrl: props.project.gitUrl, path })
    if (mine !== fileGeneration) return
    file.value = r
    if (r.kind !== 'text') notText.value = new Set(notText.value).add(path)
    version.value = r.kind === 'text' ? r.version : ''
    editorKey.value++
  } catch (e: any) {
    if (mine === fileGeneration) fileError.value = String(e?.message ?? e)
  } finally {
    if (mine === fileGeneration) fileLoading.value = false
  }
}
function closeFile() {
  if (dirty.value && !window.confirm(t('files.discard', { path: openPath.value }))) return
  fileGeneration++
  openPath.value = ''
  file.value = undefined
  dirty.value = false
}
let closing = false // closing the view for good: nothing to remember
function closeAll() {
  if (dirty.value && !window.confirm(t('files.discard', { path: openPath.value }))) return
  dirty.value = false
  closing = true
  emit('close')
}

async function save(force = false): Promise<boolean> {
  if (readOnly.value || !cwd.value || !editor.value || saving.value) return false
  saving.value = true
  saveError.value = ''
  try {
    const r = await platform.writeCheckoutFile({ cwd: cwd.value, path: openPath.value, text: editor.value.getText(), baseVersion: version.value, force })
    if (r.ok) { version.value = r.version; dirty.value = false; saved.value = true; conflict.value = false; if (props.task) noteManualEdit(props.task, openPath.value) }
    else conflict.value = true
    return r.ok
  } catch (e: any) {
    saveError.value = String(e?.message ?? e)
    return false
  } finally {
    saving.value = false
  }
}

/** Saves unsaved edits (before the view is left); says whether nothing is left unsaved. */
async function flush(): Promise<boolean> {
  if (!dirty.value) return true
  return save()
}
/** What the parent remembers of this view, to put it back as it was. */
let lastScroll = props.initialState?.scroll ?? 0
function snapshot(): FileViewState {
  return { path: openPath.value || undefined, open: [...open.value], scroll: lastScroll, treeWidth: treeWidth.value }
}
watch([openPath, open, treeWidth], () => { if (props.task) emit('state', props.task.id, snapshot()) })
watch(dirty, (d) => { unsavedFile.value = d ? openPath.value : undefined })
const warnOnUnload = (e: BeforeUnloadEvent) => { if (dirty.value) e.preventDefault() }

// ---- Loading the file list
let gone = false
async function load() {
  if (waiting.value) return // the checkout isn't ready yet; the watcher below loads when it is
  loading.value = true
  error.value = ''
  try {
    const list = cwd.value ? await platform.listCheckoutFiles(cwd.value) : await platform.listProjectFiles(props.project.gitUrl)
    if (!gone) files.value = list
  } catch (e: any) {
    if (!gone) error.value = String(e?.message ?? e)
  } finally {
    if (!gone) loading.value = false
  }
  if (!gone && !error.value && props.initialPath) void openFile(props.initialPath, props.initialLine)
}
onMounted(() => { window.addEventListener('beforeunload', warnOnUnload); if (props.task) setLeaveSaver(flush); void load() })
watch(cwd, (now, before) => { if (now && !before) void load() })
onBeforeUnmount(() => { if (props.task && !closing) emit('state', props.task.id, snapshot()) }) // the scroll position, which is not otherwise reported
onUnmounted(() => {
  setLeaveSaver(undefined)
  gone = true; generation++; fileGeneration++; clearTimeout(timer)
  window.removeEventListener('beforeunload', warnOnUnload)
  unsavedFile.value = undefined
})

const heading = computed(() => (props.task ? t('files.taskTitle') : t('files.title')))
</script>

<template>
  <div class="files">
    <div class="head">
      <button class="close" type="button" :aria-label="t('files.close')" :title="t('common.close')" @click="closeAll">✕</button>
      <h2>{{ heading }}</h2>
      <p class="sub">
        {{ project.name }}<template v-if="task"> · {{ taskLabel(task) }}</template><template v-if="!loading && !error && !waiting"> · {{ t('files.count', { n: files.length }) }}</template>
      </p>
      <div class="search">
        <input v-model="query" type="search" :placeholder="t('files.search')" :aria-label="t('files.search')" :disabled="loading || !!error || waiting" />
        <label><input v-model="matchCase" type="checkbox" /> {{ t('files.matchCase') }}</label>
      </div>
    </div>
    <div ref="bodyEl" class="body" :class="{ resizing }">
      <div class="tree" role="tree" :aria-label="heading" :class="{ narrow: searching || openPath }" :style="(searching || openPath) && treeWidth !== null ? { flexBasis: treeWidth + 'px' } : undefined">
        <p v-if="waiting" class="empty" role="status">{{ t('files.waiting') }}</p>
        <p v-else-if="checkoutError" class="error" role="alert">{{ checkoutError }}</p>
        <p v-else-if="loading" class="empty">{{ task ? t('files.loadingTask') : t('files.loading') }}</p>
        <p v-else-if="error" class="error" role="alert">{{ error }}</p>
        <p v-else-if="!files.length" class="empty">{{ t('files.empty') }}</p>
        <template v-else>
          <div
            v-for="r in rows"
            :key="(r.dir ? 'd:' : 'f:') + r.path"
            class="row"
            :class="{ dir: r.dir, picked: r.path === selectedPath, 'not-text': !r.dir && !isText(r.path, r.name) }"
            :data-kind="r.dir ? 'dir' : isText(r.path, r.name) ? 'text' : 'other'"
            :title="r.dir ? undefined : isText(r.path, r.name) ? t('files.kind.text') : t('files.kind.other')"
            :data-path="r.path"
            role="treeitem"
            :aria-level="r.depth + 1"
            :aria-expanded="r.dir ? open.has(r.path) : undefined"
            :aria-selected="r.path === selectedPath"
            :style="{ paddingLeft: `${r.depth * 16 + 6}px` }"
            tabindex="0"
            @click="r.dir ? toggle(r.path) : openFile(r.path)"
            @keydown.enter="r.dir ? toggle(r.path) : openFile(r.path)"
            @keydown.space.prevent="r.dir ? toggle(r.path) : openFile(r.path)"
          >
            <span class="twisty" aria-hidden="true">{{ r.dir ? (open.has(r.path) ? '▾' : '▸') : '' }}</span><span v-if="!r.dir" class="kind" aria-hidden="true">{{ isText(r.path, r.name) ? '≡' : '▪' }}</span>{{ r.name }}
          </div>
        </template>
      </div>

      <div v-if="searching || openPath" class="splitter" role="separator" aria-orientation="vertical" tabindex="0" :aria-label="t('a11y.resize')"
           data-testid="splitter" @pointerdown="onSplitDown" @pointermove="onSplitMove" @pointerup="onSplitUp" @keydown="onSplitKey" />
      <div v-if="openPath" class="viewer" data-testid="viewer">
        <div class="vbar">
          <span class="vpath" :title="openPath">{{ openPath }}</span>
          <span v-if="dirty" class="state" data-testid="dirty">{{ t('files.unsaved') }}</span>
          <span v-else-if="saved" class="state ok" role="status">{{ t('files.saved') }}</span>
          <span v-else-if="readOnly && file?.kind === 'text'" class="state">{{ t('files.readOnly') }}</span>
          <button v-if="readOnly && file?.kind === 'text'" class="act primary" type="button" @click="emit('edit', openPath, openLine)">{{ t('files.edit') }}</button>
          <button v-if="!readOnly && file?.kind === 'text'" class="act primary" type="button" :disabled="saving || !dirty" @click="save()">{{ t('files.save') }}</button>
          <button class="act" type="button" :aria-label="t('files.closeFile')" :title="t('files.closeFile')" @click="closeFile">✕</button>
        </div>
        <div v-if="conflict" class="banner" role="alert">
          {{ t('files.conflict') }}
          <button class="act" type="button" @click="save(true)">{{ t('files.overwrite') }}</button>
          <button class="act" type="button" @click="loadFile">{{ t('files.reload') }}</button>
        </div>
        <p v-if="saveError" class="banner error" role="alert">{{ saveError }}</p>
        <p v-if="fileLoading" class="empty pad" role="status">{{ t('files.opening') }}</p>
        <p v-else-if="fileError" class="error pad" role="alert">{{ fileError }}</p>
        <div v-else-if="file?.kind === 'binary'" class="empty pad">
          <p>{{ t('files.binary') }}</p>
          <button v-if="cwd" class="act" type="button" data-testid="open-external" @click="openExternal">{{ t('files.openExternal') }}</button>
        </div>
        <p v-else-if="file?.kind === 'large'" class="empty pad">{{ t('files.large', { kb: Math.round(file.size / 1024) }) }}</p>
        <CodeEditor
          v-else-if="file?.kind === 'text'"
          :key="editorKey"
          ref="editor"
          :text="file.text"
          :path="openPath"
          :read-only="readOnly"
          :line="openLine"
          :scroll="restoreScroll"
          @scroll="lastScroll = $event"
          @change="dirty = true; saved = false"
          @save="save()"
        />
      </div>
      <div v-else-if="searching" class="results" data-testid="results">
        <section class="half" data-testid="name-results" :aria-label="t('files.names')">
          <h3>{{ t('files.names') }} <span class="count">{{ nameMatches.length }}</span></h3>
          <div class="scroll">
            <p v-if="!nameMatches.length" class="empty">{{ t('files.noMatches') }}</p>
            <button v-for="p in nameMatches.slice(0, MAX_NAMES)" :key="p" class="hit" type="button" @click="openFile(p)">{{ p }}</button>
            <p v-if="nameMatches.length > MAX_NAMES" class="empty">{{ t('files.truncated', { n: MAX_NAMES }) }}</p>
          </div>
        </section>
        <section class="half" data-testid="content-results" :aria-label="t('files.contents')">
          <h3>{{ t('files.contents') }} <span v-if="content" class="count">{{ content.matches.length }}{{ content.truncated ? '+' : '' }}</span></h3>
          <div class="scroll">
            <p v-if="query.length < MIN_CONTENT_QUERY" class="empty">{{ t('files.tooShort', { n: MIN_CONTENT_QUERY }) }}</p>
            <p v-else-if="contentBusy" class="empty" role="status">{{ t('files.searching') }}</p>
            <p v-else-if="contentError" class="error" role="alert">{{ contentError }}</p>
            <p v-else-if="content && !content.matches.length" class="empty">{{ t('files.noMatches') }}</p>
            <div v-for="g in contentGroups" :key="g.path" class="group">
              <button class="hit file" type="button" @click="openFile(g.path)">{{ g.path }}</button>
              <button v-for="l in g.lines" :key="l.line" class="hit line" type="button" @click="openFile(g.path, l.line)"><span class="no">{{ l.line }}</span>{{ l.text }}</button>
            </div>
            <p v-if="content?.truncated" class="empty">{{ t('files.truncated', { n: content.matches.length }) }}</p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.files { display: flex; flex-direction: column; height: 100%; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; font: inherit; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.close:hover { border-color: var(--c-running); }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.sub { margin: 0 0 8px; color: var(--fg-dim); font-size: 0.923rem; }
.search { display: flex; gap: 12px; align-items: center; }
.search input[type='search'] { flex: 1; min-width: 0; font: inherit; padding: 4px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.search label { flex: none; font-size: 0.923rem; color: var(--fg-dim); white-space: nowrap; }
.body { flex: 1; min-height: 0; display: flex; }
.tree { flex: 1; min-width: 0; overflow: auto; padding: 8px 14px 16px; font-family: ui-monospace, monospace; font-size: 0.923rem; }
.tree.narrow { flex: 0 0 30%; }
.splitter { flex: none; width: 5px; margin: 0 -2px; z-index: 1; cursor: col-resize; position: relative; }
.splitter::after { content: ''; position: absolute; left: 2px; top: 0; bottom: 0; width: 1px; background: var(--border); }
.splitter:hover::after, .splitter:focus-visible::after, .resizing .splitter::after { background: var(--c-running); width: 2px; left: 1.5px; }
.splitter:focus { outline: none; }
.body.resizing { cursor: col-resize; user-select: none; }
.row { padding-top: 2px; padding-bottom: 2px; white-space: nowrap; cursor: pointer; }
.row.dir { font-weight: 600; }
.row:hover { background: var(--bg-hover); }
.row.picked { background: var(--bg-selected); }
.twisty { display: inline-block; width: 1.2em; color: var(--fg-dim); }
.kind { display: inline-block; width: 1.2em; color: var(--c-running); }
.row.not-text { color: var(--fg-dim); }
.row.not-text .kind { color: var(--c-idle); }
.viewer { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.vbar { flex: none; display: flex; gap: 8px; align-items: center; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--bg-hover); }
.vpath { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; font-size: 0.923rem; }
.state { flex: none; font-size: 0.846rem; color: var(--fg-dim); }
.state.ok { color: var(--c-done); }
.act { flex: none; font: inherit; padding: 2px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); cursor: pointer; }
.act:hover:not(:disabled) { border-color: var(--c-running); }
.act:disabled { opacity: 0.5; cursor: default; }
.act.primary { border-color: var(--c-running); color: var(--c-running); }
.banner { flex: none; margin: 0; padding: 6px 12px; display: flex; gap: 8px; align-items: center; background: var(--bg-selected); border-bottom: 1px solid var(--border); font-size: 0.923rem; }
.banner.error { color: var(--c-error); }
.pad { padding: 12px 16px; }
.results { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.half { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.half + .half { border-top: 1px solid var(--border); }
h3 { flex: none; margin: 0; padding: 6px 14px; font-size: 0.923rem; background: var(--bg-hover); border-bottom: 1px solid var(--border); }
.count { color: var(--fg-dim); font-weight: 400; margin-left: 4px; }
.scroll { flex: 1; min-height: 0; overflow: auto; padding: 4px 14px 10px; font-family: ui-monospace, monospace; font-size: 0.923rem; }
.hit { display: block; width: 100%; text-align: left; padding: 2px 4px; border: 0; background: transparent; color: var(--fg); font: inherit; cursor: pointer; white-space: nowrap; }
.hit:hover { background: var(--bg-hover); color: var(--c-running); }
.hit.file { font-weight: 600; margin-top: 6px; }
.hit.line { padding-left: 12px; white-space: pre; color: var(--fg-dim); }
.no { display: inline-block; min-width: 3.5em; margin-right: 8px; text-align: right; color: var(--c-idle); }
:root:is([data-theme='dark'], [data-theme='vdu']) .no { color: var(--fg-dim); }
.empty { color: var(--fg-dim); font-family: system-ui, sans-serif; }
.error { color: var(--c-error); }
</style>
