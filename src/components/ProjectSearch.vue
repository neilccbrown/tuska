<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { platform } from '../platform'
import { harnessFor } from '../model/settings'
import { buildDigest, conversationOf, parseAnswer, type AiHit } from '../model/aiSearch'
import { taskLabel } from '../model/taskLabel'
import { invalidRegex, MIN_SEARCH_LENGTH, searchProject, type HitSource } from '../model/search'
import type { Project } from '../model/types'

const props = defineProps<{ project: Project; initialQuery?: string; initialRegex?: boolean }>()
const emit = defineEmits<{ select: [taskId: string, index?: number, source?: HitSource]; close: []; query: [query: string, regex: boolean] }>()

const DEBOUNCE_MS = 150
const input = ref<HTMLInputElement>()
const query = ref(props.initialQuery ?? '')
const regex = ref(props.initialRegex ?? false)
/** The query the results are for (trails `query` by the debounce). */
const applied = ref(query.value)
let timer: ReturnType<typeof setTimeout> | undefined
const appliedRegex = ref(regex.value)
watch([query, regex], ([q, r]) => {
  clearTimeout(timer)
  timer = setTimeout(() => { applied.value = q; appliedRegex.value = r; emit('query', q, r) }, DEBOUNCE_MS)
})
onBeforeUnmount(() => clearTimeout(timer))
onMounted(() => input.value?.focus())

// AI search: asked for on purpose (Enter or Ask), since it sends conversation excerpts to the model and costs a call.
const mode = ref<'text' | 'ai'>('text')
const aiBusy = ref(false)
const aiError = ref('')
/** undefined until a question has been asked; [] when nothing fit. */
const aiHits = ref<AiHit[]>()
let aiRun = 0
async function askAi() {
  const q = query.value.trim()
  if (!q || aiBusy.value) return
  const run = ++aiRun
  aiBusy.value = true
  aiError.value = ''
  try {
    const { answer } = await platform.askAiSearch({ query: q, digest: buildDigest(props.project), harness: harnessFor(props.project) })
    if (run === aiRun) aiHits.value = parseAnswer(props.project, answer)
  } catch (e) {
    if (run === aiRun) { aiError.value = e instanceof Error ? e.message : String(e); aiHits.value = undefined }
  } finally {
    if (run === aiRun) aiBusy.value = false
  }
}
watch(mode, () => { aiRun++; aiBusy.value = false; aiError.value = ''; aiHits.value = undefined })
const aiRows = computed(() => (aiHits.value ?? []).map((h) => {
  const task = props.project.tasks.find((x) => x.id === h.taskId)
  const m = h.index === undefined || !task ? undefined : conversationOf(task, h)[h.index]
  const text = m && 'text' in m ? m.text.replace(/\s+/g, ' ').trim() : ''
  return { ...h, label: task ? taskLabel(task) : '', kind: m?.kind, excerpt: text.length > 120 ? text.slice(0, 120) + '…' : text }
}))

const results = computed(() => searchProject(props.project, applied.value, { regex: appliedRegex.value }))
const searching = computed(() => applied.value.trim().length >= MIN_SEARCH_LENGTH)
const badRegex = computed(() => appliedRegex.value && searching.value && invalidRegex(applied.value))
</script>

<template>
  <section class="project-search" data-testid="project-search" :aria-label="t('search.title', { project: project.name })" @keydown.esc="emit('close')">
    <div class="head">
      <input ref="input" v-model="query" type="search" class="q" data-testid="search-input" :placeholder="mode === 'ai' ? t('search.ai.placeholder') : t('search.placeholder')" :aria-label="t('search.placeholder')" @keydown.enter="mode === 'ai' && askAi()" />
      <div class="modes" role="group" :aria-label="t('search.mode')">
        <button type="button" :aria-pressed="mode === 'text'" data-testid="search-mode-text" @click="mode = 'text'">{{ t('search.mode.text') }}</button>
        <button type="button" :aria-pressed="mode === 'ai'" data-testid="search-mode-ai" @click="mode = 'ai'">{{ t('search.mode.ai') }}</button>
      </div>
      <button v-if="mode === 'ai'" type="button" class="close" data-testid="search-ask" :disabled="aiBusy || !query.trim()" @click="askAi">{{ t('search.ai.ask') }}</button>
      <label v-else class="rx" :title="t('search.regex.title')"><input v-model="regex" type="checkbox" data-testid="search-regex" /> {{ t('search.regex') }}</label>
      <button type="button" class="close" @click="emit('close')">{{ t('search.close') }}</button>
    </div>
    <div class="body" role="region" aria-live="polite">
      <template v-if="mode === 'ai'">
        <p class="hint">{{ t('search.ai.note') }}</p>
        <p v-if="aiBusy" class="hint" data-testid="search-ai-busy">{{ t('search.ai.busy') }}</p>
        <p v-else-if="aiError" class="hint error" role="alert" data-testid="search-ai-error">{{ t('search.ai.error', { error: aiError }) }}</p>
        <p v-else-if="aiHits && !aiHits.length" class="hint" data-testid="search-none">{{ t('search.none') }}</p>
        <button v-for="h in aiRows" v-else :key="`${h.taskId}/${h.source}${h.pastIndex ?? ''}/${h.index}`" type="button" class="hit ai" data-testid="search-ai-result" @click="emit('select', h.taskId, h.index, h.source)">
          <span class="name">{{ h.label }}</span>
          <span class="snip"><template v-if="h.excerpt"><span class="who">{{ h.kind }}</span> <span v-if="h.source !== 'task'" class="tag">{{ t(h.source === 'engage' ? 'search.engage' : 'search.engagePast') }}</span> {{ h.excerpt }}<br></template><span v-else-if="h.source !== 'task'" class="tag">{{ t(h.source === 'engage' ? 'search.engage' : 'search.engagePast') }}<br></span><em>{{ h.reason }}</em></span>
        </button>
      </template>
      <template v-else>
      <p v-if="!searching" class="hint">{{ t('search.hint', { n: MIN_SEARCH_LENGTH }) }}</p>
      <p v-else-if="badRegex" class="hint error" data-testid="search-bad-regex">{{ t('search.regex.invalid') }}</p>
      <p v-else-if="!results.length" class="hint" data-testid="search-none">{{ t('search.none') }}</p>
      <section v-for="r in results" v-else :key="r.taskId" class="task" data-testid="search-task">
        <button type="button" class="task-head" @click="emit('select', r.taskId)">
          <span class="name">{{ r.label }}</span>
          <span v-if="r.archived" class="tag">{{ t('search.archived') }}</span>
          <span v-if="r.titleMatch" class="tag">{{ t('search.titleMatch') }}</span>
          <span class="count">{{ r.total }}</span>
        </button>
        <button v-for="h in r.hits" :key="h.index" type="button" class="hit" data-testid="search-result" @click="emit('select', r.taskId, h.index, h.source)">
          <span class="who">{{ h.kind }}</span>
          <span v-if="h.source !== 'task'" class="tag">{{ t(h.source === 'engage' ? 'search.engage' : 'search.engagePast') }}</span>
          <span class="snip"><template v-for="(s, i) in h.segments" :key="i"><mark v-if="s.match">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template></span>
        </button>
        <p v-if="r.total > r.hits.length" class="more">{{ t('search.more', { n: r.total - r.hits.length }) }}</p>
      </section>
      </template>
    </div>
  </section>
</template>

<style scoped>
.project-search { display: flex; flex-direction: column; height: 100%; }
.head { flex: none; display: flex; gap: 12px; align-items: center; padding: 14px 20px 10px; border-bottom: 1px solid var(--border); }
.q { flex: 1; min-width: 0; font: inherit; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.modes { flex: none; display: flex; }
.modes button { font: inherit; padding: 2px 8px; border: 1px solid var(--border); background: var(--bg); color: var(--fg-dim); cursor: pointer; }
.modes button + button { border-left: 0; }
.modes button:first-child { border-radius: 4px 0 0 4px; }
.modes button:last-child { border-radius: 0 4px 4px 0; }
.modes button[aria-pressed='true'] { background: var(--bg-selected); color: var(--fg); }
.close:disabled { opacity: 0.5; cursor: default; }
.hit.ai { flex-direction: column; gap: 2px; padding-left: 6px; }
.hit.ai .name { font-weight: 600; }
.rx { flex: none; display: flex; gap: 4px; align-items: center; font-size: 0.923rem; color: var(--fg-dim); white-space: nowrap; }
.error { color: var(--c-error); }
.close { flex: none; padding: 2px 8px; font: inherit; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.close:hover { border-color: var(--c-running); }
.body { flex: 1; min-height: 0; overflow: auto; padding: 8px 20px 16px; }
.hint { color: var(--fg-dim); }
.task { margin-bottom: 14px; }
.task-head, .hit { all: unset; box-sizing: border-box; display: flex; gap: 8px; align-items: baseline; width: 100%; cursor: pointer; }
.task-head { padding: 4px 6px; font-weight: 600; }
.task-head:hover, .hit:hover, .task-head:focus-visible, .hit:focus-visible { background: var(--bg-hover); }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag, .count, .who { flex: none; font-size: 0.846rem; font-weight: 400; color: var(--fg-dim); }
.count { margin-left: auto; }
.hit { padding: 3px 6px 3px 18px; }
.snip { min-width: 0; overflow-wrap: anywhere; }
mark { background: var(--bg-selected); color: inherit; font-weight: 600; border-radius: 2px; }
.more { margin: 2px 0 0 18px; font-size: 0.846rem; color: var(--fg-dim); }
</style>
