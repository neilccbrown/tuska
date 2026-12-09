<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { t } from '../i18n'
import { ago } from '../model/ago'
import { platform, type CiRun, type CiRunList } from '../platform'
import CiStateIcon from './CiStateIcon.vue'
import ExternalLinkIcon from './ExternalLinkIcon.vue'

/** The recent CI runs of one repository. `label` heads the section when there is more than one. */
const props = defineProps<{ url: string; label?: string }>()
const emit = defineEmits<{ pick: [run: CiRun] }>()

const runs = ref<CiRun[]>([])
const meta = ref<Pick<CiRunList, 'forge' | 'project' | 'authenticated' | 'signIn'>>()
const hasMore = ref(false)
const page = ref(0)
const loading = ref(false)
const error = ref('')

let gone = false
async function more() {
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listCiRuns({ ciUrl: props.url, page: page.value + 1 })
    if (gone) return
    page.value++
    // New runs push older ones onto the next page, so a page can repeat some already shown.
    const seen = new Set(runs.value.map((r) => r.id))
    runs.value = [...runs.value, ...list.runs.filter((r) => !seen.has(r.id))]
    hasMore.value = list.hasMore
    meta.value = list
  } catch (e: any) {
    if (!gone) error.value = String(e?.message ?? e)
  } finally {
    loading.value = false
  }
}
onMounted(more)
onUnmounted(() => { gone = true })
</script>

<template>
  <section :aria-label="label && t('ciRuns.section', { source: label })">
    <h3 v-if="label || meta">
      {{ label }}<template v-if="meta"><span class="repo">{{ label ? ' · ' : '' }}{{ meta.forge }} {{ meta.project }}</span></template>
      <span v-if="meta && meta.authenticated === false" class="repo"> · <template v-for="(part, n) in t('issues.anon', { cmd: '\u0000' }).split('\u0000')" :key="n"><code v-if="n">{{ meta.signIn ?? 'gh auth login' }}</code>{{ part }}</template></span>
    </h3>
    <div v-if="runs.length" role="list">
      <div v-for="r in runs" :key="r.id" class="run" role="listitem">
        <!-- Any finished run that did not pass (failed, cancelled, skipped) can be picked; passed and still-running runs keep the space so the rows line up. -->
        <div class="action">
          <button v-if="r.state !== 'passed' && r.state !== 'pending'" class="fix" @click="emit('pick', r)">{{ t('issues.fix') }}</button>
          <span v-else class="fix placeholder" aria-hidden="true">{{ t('issues.fix') }}</span>
        </div>
        <CiStateIcon :state="r.state" />
        <div class="main">
          <a :href="r.url" target="_blank" rel="noopener noreferrer" class="title">{{ r.title ?? r.name }}&nbsp;<ExternalLinkIcon class="external" /></a>
          <div class="meta">{{ [r.title && r.title !== r.name ? r.name : '', r.branch, r.sha?.slice(0, 7), ago(r.createdAt)].filter(Boolean).join(' · ') }}</div>
        </div>
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="loading" class="empty">{{ t('common.loading') }}</p>
    <p v-else-if="!error && !runs.length" class="empty">{{ t('ciRuns.none') }}</p>
    <button v-if="hasMore && !loading" class="more" @click="more">{{ t('issues.more') }}</button>
  </section>
</template>

<style scoped>
section { min-height: 0; overflow: auto; padding: 6px 20px 16px; }
h3 { margin: 4px 0; font-size: 1rem; }
.repo { color: var(--fg-dim); font-weight: 400; font-size: 0.923rem; }
button, .fix { font: inherit; padding: 4px 8px; border: 1px solid var(--border); border-radius: 4px; }
button { cursor: pointer; background: var(--bg-hover); color: var(--fg); }
button:hover { border-color: var(--c-running); }
.run { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); }
.action { flex: none; display: flex; }
.fix { white-space: nowrap; }
button.fix { border-color: var(--c-running); color: var(--c-running); }
.placeholder { visibility: hidden; }
.main { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.title { color: var(--fg); font-weight: 600; text-decoration: none; }
.title:hover { color: var(--c-running); text-decoration: underline; }
.external { vertical-align: -1px; }
.meta { margin-top: 3px; font-size: 0.923rem; color: var(--fg-dim); }
.more { margin-top: 10px; }
.empty { color: var(--fg-dim); }
.error { color: var(--c-error); }
</style>
