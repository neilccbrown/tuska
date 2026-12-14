<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { ago } from '../model/ago'
import { canSignInToGitLab, gitlabSignIns, openGitLabSignIn, signInHostIn } from '../model/gitlab'
import { platform, type CiRun, type CiRunList } from '../platform'
import CiStateIcon from './CiStateIcon.vue'
import ExternalLinkIcon from './ExternalLinkIcon.vue'

/** The recent CI runs of one repository. `label` heads the section when there is more than one. */
const props = defineProps<{ url: string; label?: string }>()
const emit = defineEmits<{ ticked: [runs: CiRun[]] }>()

const runs = ref<CiRun[]>([])
/** Any finished run that did not pass (failed, cancelled, skipped) can be ticked. */
const fixable = (r: CiRun) => r.state !== 'passed' && r.state !== 'pending'
const ticks = ref(new Set<string>())
// In the order shown; a run no longer listed (the list is being fetched again) does not count.
const ticked = computed(() => runs.value.filter((r) => fixable(r) && ticks.value.has(r.id)))
watch(ticked, (list) => emit('ticked', list))
function setTick(id: string, on: boolean) {
  if (on) ticks.value.add(id)
  else ticks.value.delete(id)
}
const meta = ref<Pick<CiRunList, 'forge' | 'project' | 'authenticated' | 'signIn' | 'signInHost'>>()
const hasMore = ref(false)
const page = ref(0)
const loading = ref(false)
const error = ref('')
/** A private GitLab project cannot be listed without signing in: the GitLab to offer that for. */
const errorSignIn = computed(() => (canSignInToGitLab() ? signInHostIn(error.value) : undefined))

let gone = false
/** Starting again makes answers to earlier requests irrelevant. */
let generation = 0
async function more() {
  const mine = generation
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listCiRuns({ ciUrl: props.url, page: page.value + 1 })
    if (gone || mine !== generation) return
    page.value++
    // New runs push older ones onto the next page, so a page can repeat some already shown.
    const seen = new Set(runs.value.map((r) => r.id))
    runs.value = [...runs.value, ...list.runs.filter((r) => !seen.has(r.id))]
    hasMore.value = list.hasMore
    meta.value = list
  } catch (e: any) {
    if (!gone && mine === generation) error.value = String(e?.message ?? e)
  } finally {
    if (mine === generation) loading.value = false
  }
}
onMounted(more)
// Signed in to (or out of) a GitLab: list again with the new access.
watch(gitlabSignIns, () => {
  generation++
  runs.value = []
  page.value = 0
  hasMore.value = false
  void more()
})
onUnmounted(() => { gone = true })
</script>

<template>
  <section :aria-label="label && t('ciRuns.section', { source: label })">
    <h3 v-if="label || meta">
      {{ label }}<template v-if="meta"><span class="repo">{{ label ? ' · ' : '' }}{{ meta.forge }} {{ meta.project }}</span></template>
      <span v-if="meta && meta.authenticated === false" class="repo"> · <template v-if="meta.signInHost">{{ t('gitlab.anon') }}<template v-if="canSignInToGitLab()"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(meta.signInHost)">{{ t('gitlab.signInShort') }}</button></template></template><template v-else><template v-for="(part, n) in t('issues.anon', { cmd: '\u0000' }).split('\u0000')" :key="n"><code v-if="n">{{ meta.signIn ?? 'gh auth login' }}</code>{{ part }}</template></template></span>
    </h3>
    <div v-if="runs.length" role="list">
      <div v-for="r in runs" :key="r.id" class="run" role="listitem">
        <!-- Passed and still-running runs have no tickbox but keep its space, so the rows line up. -->
        <div class="tick">
          <input v-if="fixable(r)" type="checkbox" :checked="ticks.has(r.id)" :aria-label="t('ciRuns.tick', { run: r.title ?? r.name })"
                 @change="setTick(r.id, ($event.target as HTMLInputElement).checked)">
        </div>
        <CiStateIcon :state="r.state" />
        <div class="main">
          <a :href="r.url" target="_blank" rel="noopener noreferrer" class="title">{{ r.title ?? r.name }}&nbsp;<ExternalLinkIcon class="external" /></a>
          <div class="meta">{{ [r.title && r.title !== r.name ? r.name : '', r.branch, r.sha?.slice(0, 7), ago(r.createdAt)].filter(Boolean).join(' · ') }}</div>
        </div>
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}<template v-if="errorSignIn"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(errorSignIn)">{{ t('gitlab.signInShort') }}</button></template></p>
    <p v-if="loading" class="empty">{{ t('common.loading') }}</p>
    <p v-else-if="!error && !runs.length" class="empty">{{ t('ciRuns.none') }}</p>
    <button v-if="hasMore && !loading" class="more" @click="more">{{ t('issues.more') }}</button>
  </section>
</template>

<style scoped>
section { min-height: 0; overflow: auto; padding: 6px 20px 16px; }
h3 { margin: 4px 0; font-size: 1rem; }
.repo { color: var(--fg-dim); font-weight: 400; font-size: 0.923rem; }
button { font: inherit; padding: 4px 8px; border: 1px solid var(--border); border-radius: 4px; }
button { cursor: pointer; background: var(--bg-hover); color: var(--fg); }
button:hover { border-color: var(--c-running); }
.run { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); }
.tick { flex: none; display: flex; width: 18px; }
.tick input { width: 18px; height: 18px; margin: 0; cursor: pointer; accent-color: var(--c-running); }
.main { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.title { color: var(--fg); font-weight: 600; text-decoration: none; }
.title:hover { color: var(--c-running); text-decoration: underline; }
.external { vertical-align: -1px; }
.meta { margin-top: 3px; font-size: 0.923rem; color: var(--fg-dim); }
.more { margin-top: 10px; }
.empty { color: var(--fg-dim); }
.error { color: var(--c-error); }
button.link { padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; }
</style>
