<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { ancestors, matchFileNames, treeRows } from '../model/fileTree'
import { platform, type ContentSearchResult } from '../platform'

const props = defineProps<{ projectName: string; gitUrl: string }>()
const emit = defineEmits<{ close: [] }>()

const MIN_CONTENT_QUERY = 2
const files = ref<string[]>([])
const loading = ref(true)
const error = ref('')
const open = ref(new Set<string>())
const selectedPath = ref('')
const rows = computed(() => treeRows(files.value, open.value))

function toggle(path: string) {
  const s = new Set(open.value)
  s.has(path) ? s.delete(path) : s.add(path)
  open.value = s
}

// Search: file names are matched here, instantly; contents by the backend (git grep), which takes longer.
const query = ref('')
const matchCase = ref(false)
const searching = computed(() => query.value !== '')
const nameMatches = computed(() => matchFileNames(files.value, query.value, matchCase.value))
const content = ref<ContentSearchResult>()
const contentBusy = ref(false)
const contentError = ref('')
const MAX_NAMES = 500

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
    const r = await platform.searchProjectContent({ gitUrl: props.gitUrl, query: q, matchCase: matchCase.value })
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

/** Shows a search result in the tree: opens its folders, highlights it and scrolls to it. */
async function reveal(path: string) {
  const s = new Set(open.value)
  for (const a of ancestors(path)) s.add(a)
  open.value = s
  selectedPath.value = path
  await nextTick()
  for (const el of document.querySelectorAll<HTMLElement>('.tree [data-path]')) if (el.dataset.path === path) el.scrollIntoView({ block: 'nearest' })
}

let gone = false
async function load() {
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listProjectFiles(props.gitUrl)
    if (!gone) files.value = list
  } catch (e: any) {
    if (!gone) error.value = String(e?.message ?? e)
  } finally {
    if (!gone) loading.value = false
  }
}
onMounted(load)
onUnmounted(() => { gone = true; generation++; clearTimeout(timer) })
</script>

<template>
  <div class="files">
    <div class="head">
      <button class="close" type="button" :aria-label="t('files.close')" :title="t('common.close')" @click="emit('close')">✕</button>
      <h2>{{ t('files.title') }}</h2>
      <p class="sub">{{ projectName }}<template v-if="!loading && !error"> · {{ t('files.count', { n: files.length }) }}</template></p>
      <div class="search">
        <input v-model="query" type="search" :placeholder="t('files.search')" :aria-label="t('files.search')" :disabled="loading || !!error" />
        <label><input v-model="matchCase" type="checkbox" /> {{ t('files.matchCase') }}</label>
      </div>
    </div>
    <div class="body">
      <div class="tree" role="tree" :aria-label="t('files.title')" :class="{ narrow: searching }">
        <p v-if="loading" class="empty">{{ t('files.loading') }}</p>
        <p v-else-if="error" class="error" role="alert">{{ error }}</p>
        <p v-else-if="!files.length" class="empty">{{ t('files.empty') }}</p>
        <template v-else>
          <div
            v-for="r in rows"
            :key="(r.dir ? 'd:' : 'f:') + r.path"
            class="row"
            :class="{ dir: r.dir, picked: r.path === selectedPath }"
            :data-path="r.path"
            role="treeitem"
            :aria-level="r.depth + 1"
            :aria-expanded="r.dir ? open.has(r.path) : undefined"
            :aria-selected="r.path === selectedPath"
            :style="{ paddingLeft: `${r.depth * 16 + 6}px` }"
            :tabindex="r.dir ? 0 : -1"
            @click="r.dir ? toggle(r.path) : (selectedPath = r.path)"
            @keydown.enter="r.dir && toggle(r.path)"
            @keydown.space.prevent="r.dir && toggle(r.path)"
          >
            <span class="twisty" aria-hidden="true">{{ r.dir ? (open.has(r.path) ? '▾' : '▸') : '' }}</span>{{ r.name }}
          </div>
        </template>
      </div>
      <div v-if="searching" class="results" data-testid="results">
        <section class="half" data-testid="name-results" :aria-label="t('files.names')">
          <h3>{{ t('files.names') }} <span class="count">{{ nameMatches.length }}</span></h3>
          <div class="scroll">
            <p v-if="!nameMatches.length" class="empty">{{ t('files.noMatches') }}</p>
            <button v-for="p in nameMatches.slice(0, MAX_NAMES)" :key="p" class="hit" type="button" @click="reveal(p)">{{ p }}</button>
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
              <button class="hit file" type="button" @click="reveal(g.path)">{{ g.path }}</button>
              <div v-for="l in g.lines" :key="l.line" class="line"><span class="no">{{ l.line }}</span>{{ l.text }}</div>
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
.tree.narrow { flex: 0 0 38%; border-right: 1px solid var(--border); }
.row { padding-top: 2px; padding-bottom: 2px; white-space: nowrap; }
.row.dir { cursor: pointer; font-weight: 600; }
.row.dir:hover { background: var(--bg-hover); }
.row.picked { background: var(--bg-selected); }
.twisty { display: inline-block; width: 1.2em; color: var(--fg-dim); }
.results { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.half { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
.half + .half { border-top: 1px solid var(--border); }
h3 { flex: none; margin: 0; padding: 6px 14px; font-size: 0.923rem; background: var(--bg-hover); border-bottom: 1px solid var(--border); }
.count { color: var(--fg-dim); font-weight: 400; margin-left: 4px; }
.scroll { flex: 1; min-height: 0; overflow: auto; padding: 4px 14px 10px; font-family: ui-monospace, monospace; font-size: 0.923rem; }
.hit { display: block; width: 100%; text-align: left; padding: 2px 4px; border: 0; background: transparent; color: var(--fg); font: inherit; cursor: pointer; white-space: nowrap; }
.hit:hover { background: var(--bg-hover); color: var(--c-running); }
.hit.file { font-weight: 600; margin-top: 6px; }
.line { padding: 0 4px 0 12px; white-space: pre; color: var(--fg-dim); }
.no { display: inline-block; min-width: 3.5em; margin-right: 8px; text-align: right; color: var(--c-idle); }
.empty { color: var(--fg-dim); font-family: system-ui, sans-serif; }
.error { color: var(--c-error); }
</style>
