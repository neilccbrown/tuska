<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Markdown from './Markdown.vue'
import { t, type MessageKey } from '../i18n'
import { ago } from '../model/ago'
import { layoutGraph, type GraphLine } from '../model/gitGraph'
import { harnessFor } from '../model/settings'
import { taskLabel } from '../model/taskLabel'
import type { Project, Task } from '../model/types'
import { platform, type Commit, type CommitDetail, type History, type HistorySource } from '../platform'

/** The latest commits of a project's shared repository or, when given a task, of that task's own checkout. */
const props = defineProps<{ project: Project; task?: Task }>()
const emit = defineEmits<{ close: [] }>()

const ROW = 26
const LANE = 14
const COLORS = 8

const cwd = computed(() => (props.task?.checkout && 'path' in props.task.checkout ? props.task.checkout.path : undefined))
const checkoutError = computed(() => (props.task?.checkout?.state === 'error' ? props.task.checkout.error : props.task?.checkout?.state === 'removed' ? t('files.removed') : ''))
const waiting = computed(() => !!props.task && !cwd.value && !checkoutError.value)
const source = (): HistorySource => (cwd.value ? { cwd: cwd.value } : { gitUrl: props.project.gitUrl })

const history = ref<History>()
const error = ref('')
const graph = computed(() => layoutGraph(history.value?.commits ?? []))
const graphWidth = computed(() => graph.value.width * LANE)
const heading = computed(() => (props.task ? t('history.taskTitle') : t('history.title')))

const x = (lane: number) => lane * LANE + LANE / 2
/** A straight line within a lane, or a curve between two. */
function linePath({ from, to, part }: GraphLine) {
  const y1 = part === 'bottom' ? ROW / 2 : 0
  const y2 = part === 'top' ? ROW / 2 : ROW
  const mid = (y1 + y2) / 2
  return from === to ? `M${x(from)} ${y1}V${y2}` : `M${x(from)} ${y1}C${x(from)} ${mid} ${x(to)} ${mid} ${x(to)} ${y2}`
}

let gone = false
async function load() {
  if (waiting.value || checkoutError.value) return // the watcher below loads once the checkout is ready
  error.value = ''
  try {
    const result = await platform.getHistory(source())
    if (!gone) history.value = result
  } catch (e) {
    if (!gone) error.value = e instanceof Error ? e.message : String(e)
  }
}
onMounted(load)
watch(cwd, (now, before) => { if (now && !before) void load() })
onUnmounted(() => { gone = true })

// ---- The selected commit
const selected = ref<Commit>()
const detail = ref<CommitDetail>()
const detailError = ref('')
async function select(commit: Commit) {
  if (selected.value?.sha === commit.sha && !detailError.value) return
  selected.value = commit
  detail.value = undefined
  detailError.value = ''
  try {
    const result = await platform.getCommit({ ...source(), sha: commit.sha })
    if (selected.value?.sha === commit.sha) detail.value = result // another commit may have been picked meanwhile
  } catch (e) {
    if (selected.value?.sha === commit.sha) detailError.value = e instanceof Error ? e.message : String(e)
  }
}

// ---- AI summaries, made only when asked for and kept while the view is open, so each is paid for once.
const summaries = ref<Record<string, { busy?: boolean; text?: string; error?: string }>>({})
const summary = computed(() => (selected.value ? summaries.value[selected.value.sha] : undefined))
async function summarize() {
  const sha = selected.value?.sha
  if (!sha || summaries.value[sha]?.busy) return
  summaries.value[sha] = { busy: true }
  try {
    const { summary: text } = await platform.summarizeCommit({ ...source(), sha, harness: harnessFor(props.project) })
    summaries.value[sha] = { text }
  } catch (e) {
    summaries.value[sha] = { error: e instanceof Error ? e.message : String(e) }
  }
}

/** Up/Down (and Home/End) move between commits. */
function onKey(e: KeyboardEvent) {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')]
  const i = items.indexOf(e.target as HTMLButtonElement)
  if (i < 0) return
  e.preventDefault()
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
  items[next].focus()
}

const when = (iso: string) => new Date(iso).toLocaleString()
const statusKey = (status: string) => `history.status.${'ADMRCT'.includes(status) ? status : 'M'}` as MessageKey
</script>

<template>
  <div class="history">
    <div class="head">
      <button class="close" type="button" :aria-label="t('history.close')" :title="t('common.close')" @click="emit('close')">✕</button>
      <h2>{{ heading }}</h2>
      <p class="sub">
        {{ project.name }}<template v-if="task"> · {{ taskLabel(task) }}</template><template v-if="history?.truncated"> · {{ t('history.latest', { n: history.commits.length }) }}</template>
      </p>
    </div>

    <p v-if="waiting" class="note" role="status">{{ t('files.waiting') }}</p>
    <p v-else-if="checkoutError" class="note error" role="alert">{{ checkoutError }}</p>
    <p v-else-if="error" class="note error" role="alert">{{ error }}</p>
    <p v-else-if="!history" class="note" role="status">{{ task ? t('files.loadingTask') : t('files.loading') }}</p>
    <p v-else-if="!history.commits.length" class="note">{{ t('history.empty') }}</p>
    <ul v-else class="commits" :aria-label="heading" @keydown="onKey">
      <li v-for="(c, i) in history.commits" :key="c.sha">
        <button type="button" class="commit" :class="{ local: c.localOnly, picked: selected?.sha === c.sha }" :title="c.localOnly ? t('history.localOnly') : undefined" :aria-current="selected?.sha === c.sha || undefined" :data-sha="c.sha" @click="select(c)">
          <svg class="graph" :width="graphWidth" :height="ROW" aria-hidden="true">
            <path v-for="(l, n) in graph.rows[i].lines" :key="n" :class="`c${l.color % COLORS}`" :d="linePath(l)" />
            <circle :class="[`c${graph.rows[i].color % COLORS}`, { merge: c.parents.length > 1 }]" :cx="x(graph.rows[i].lane)" :cy="ROW / 2" r="4" />
          </svg>
          <span class="message">
            <span v-for="r in c.refs" :key="`${r.kind}/${r.name}`" class="ref" :class="[r.kind, { current: r.current }]" :data-kind="r.kind" :title="t(`history.ref.${r.kind}` as MessageKey)">{{ r.name }}</span>
            <span class="subject" :title="c.localOnly ? `${c.subject}\n${t('history.localOnly')}` : c.subject">{{ c.subject }}</span>
          </span>
          <span class="author">{{ c.author }}</span>
          <span class="date" :title="when(c.date)">{{ ago(c.date) }}</span>
          <span v-if="c.localOnly" class="sr-only">{{ t('history.localOnly') }}</span>
        </button>
      </li>
    </ul>

    <section v-if="selected" class="detail-pane" :aria-label="t('history.detail')" data-testid="commit-detail">
      <div class="dhead">
        <div class="dtext">
          <h3>{{ selected.subject }}</h3>
          <p><code>{{ selected.sha.slice(0, 10) }}</code> · {{ selected.author }} · {{ when(selected.date) }}</p>
        </div>
        <button class="close-detail" type="button" :aria-label="t('history.closeDetail')" :title="t('common.close')" @click="selected = undefined">✕</button>
      </div>
      <p v-if="detailError" class="error" role="alert">{{ detailError }}</p>
      <p v-else-if="!detail" class="dim" role="status">{{ t('files.opening') }}</p>
      <template v-else>
        <p v-if="detail.body" class="body" data-testid="commit-body">{{ detail.body }}</p>

        <div v-if="summary?.text" class="summary" role="region" :aria-label="t('history.summary.title')">
          <h4>{{ t('history.summary.title') }}</h4>
          <Markdown :source="summary.text" />
        </div>
        <p v-else-if="summary?.busy" class="dim" role="status">{{ t('history.summary.busy') }}</p>
        <template v-else>
          <p v-if="summary?.error" class="error" role="alert">{{ t('history.summary.failed', { error: summary.error }) }}</p>
          <button class="summarize" type="button" @click="summarize">{{ t('history.summary.button') }}</button>
        </template>

        <p v-if="!detail.files.length" class="dim">{{ t('history.noFiles') }}</p>
        <ul v-else class="changed">
          <li v-for="f in detail.files" :key="f.path">
            <span class="status" :class="`s${f.status}`" :title="t(statusKey(f.status))" aria-hidden="true">{{ f.status }}</span>
            <span class="sr-only">{{ t(statusKey(f.status)) }}: </span>
            <template v-if="f.from">{{ f.from }} → </template>{{ f.path }}
          </li>
        </ul>
        <p v-if="detail.truncated" class="dim">{{ t('history.filesTruncated', { n: detail.files.length }) }}</p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.history { display: flex; flex-direction: column; height: 100%; container-type: inline-size; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; font: inherit; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.close:hover, .close-detail:hover { border-color: var(--c-running); }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.sub { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
.note { margin: 0; padding: 12px 20px; color: var(--fg-dim); }
ul { list-style: none; margin: 0; padding: 0; }
.commits { flex: 1; min-height: 0; overflow: auto; }
/* Rows have a fixed height and no gaps, so that the graph's lines join up from one row to the next. */
.commit { display: flex; align-items: center; gap: 10px; width: 100%; height: 26px; padding: 0 12px 0 8px; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.923rem; text-align: left; white-space: nowrap; cursor: pointer; }
.commit:hover { background: var(--bg-hover); }
.commit.local { background: var(--bg-local); }
.commit.local:hover { background: var(--border); }
.local .author, .local .date { color: var(--fg); }
.local circle.merge { fill: var(--bg-local); }
.commit.picked, .commit.picked:hover { background: var(--bg-selected); }
.graph { flex: none; }
.message { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; overflow: hidden; }
.subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ref { flex: none; max-width: 16em; overflow: hidden; text-overflow: ellipsis; padding: 0 6px; border: 1px solid var(--border); border-radius: 9px; font-size: 0.846rem; line-height: 1.4; }
.ref.branch, .ref.head { border-color: var(--c-running); }
.ref.current { font-weight: 700; }
.ref.remote { border-style: dashed; }
.ref.tag { border-radius: 3px; border-color: var(--c-await); }
.author { flex: none; width: 10em; overflow: hidden; text-overflow: ellipsis; color: var(--fg-dim); }
.date { flex: none; width: 6.5em; text-align: right; color: var(--fg-dim); }
.picked .author, .picked .date { color: var(--fg); }
@container (max-width: 560px) { .author { display: none; } }

path { fill: none; stroke-width: 2; }
path.c0 { stroke: #2f81f7; } path.c1 { stroke: #d1478f; } path.c2 { stroke: #2da44e; } path.c3 { stroke: #bf8700; }
path.c4 { stroke: #8957e5; } path.c5 { stroke: #1b9aaa; } path.c6 { stroke: #e5534b; } path.c7 { stroke: #768390; }
circle { stroke-width: 2; }
circle.c0 { fill: #2f81f7; stroke: #2f81f7; } circle.c1 { fill: #d1478f; stroke: #d1478f; } circle.c2 { fill: #2da44e; stroke: #2da44e; } circle.c3 { fill: #bf8700; stroke: #bf8700; }
circle.c4 { fill: #8957e5; stroke: #8957e5; } circle.c5 { fill: #1b9aaa; stroke: #1b9aaa; } circle.c6 { fill: #e5534b; stroke: #e5534b; } circle.c7 { fill: #768390; stroke: #768390; }
circle.merge { fill: var(--bg); }

.detail-pane { flex: 0 0 45%; min-height: 0; overflow: auto; padding: 8px 20px 12px; border-top: 1px solid var(--border); font-size: 0.923rem; }
.dhead { display: flex; gap: 12px; align-items: flex-start; }
.dtext { flex: 1; min-width: 0; overflow-wrap: anywhere; }
h3 { margin: 0 0 2px; font-size: 1rem; }
.dtext p { margin: 0 0 8px; color: var(--fg-dim); }
.close-detail { flex: none; padding: 0 6px; font: inherit; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.body { margin: 0 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
.summarize { padding: 2px 10px; margin-bottom: 10px; font: inherit; border: 1px solid var(--c-running); border-radius: 4px; background: var(--bg); color: var(--c-running); cursor: pointer; }
.summarize:hover { background: var(--bg-hover); }
.summary { margin: 0 0 10px; padding: 8px 12px; border: 1px solid var(--border); border-left: 3px solid var(--c-running); border-radius: 4px; }
h4 { margin: 0 0 4px; font-size: 0.846rem; color: var(--fg-dim); }
.changed li { padding: 1px 0; font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
.status { display: inline-block; width: 2em; font-weight: 700; color: var(--fg-dim); }
.status.sA { color: var(--c-done); }
.status.sD { color: var(--c-error); }
.dim { color: var(--fg-dim); }
.error { color: var(--c-error); }
</style>
