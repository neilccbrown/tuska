<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { platform, type Issue, type IssueList } from '../platform'
import ExternalLinkIcon from './ExternalLinkIcon.vue'
import { ago } from '../model/ago'
import { canSignInToGitLab, gitlabSignIns, openGitLabSignIn, signInHostIn } from '../model/gitlab'

/** Repositories whose tickets can be browsed, default first (upstream when the project has one, else origin). */
const props = defineProps<{ sources: { label: string; url: string }[]; projectName: string }>()
const emit = defineEmits<{ pick: [issue: Issue]; cancel: [] }>()

type State = 'open' | 'closed' | 'all'
const sourceIndex = ref(0)
const search = ref('')
const state = ref<State>('open')
const issues = ref<Issue[]>([])
const meta = ref<Pick<IssueList, 'trackerName' | 'project' | 'authenticated' | 'signIn' | 'signInHost'>>()
const hasMore = ref(false)
const page = ref(1)
const loading = ref(false)
const error = ref('')
/** A private GitLab project cannot be listed without signing in: the GitLab to offer that for. */
const errorSignIn = computed(() => (canSignInToGitLab() ? signInHostIn(error.value) : undefined))

// A newer request makes older ones irrelevant (typing quickly, switching filters).
let generation = 0
async function load(reset: boolean) {
  const mine = ++generation
  if (reset) { page.value = 1; issues.value = []; hasMore.value = false }
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listIssues({ repoUrl: props.sources[sourceIndex.value].url, search: search.value, state: state.value, page: page.value })
    if (mine !== generation) return
    issues.value = reset ? list.issues : [...issues.value, ...list.issues]
    hasMore.value = list.hasMore
    meta.value = list
  } catch (e: any) {
    if (mine !== generation) return
    error.value = String(e?.message ?? e)
  } finally {
    if (mine === generation) loading.value = false
  }
}
function more() { page.value++; void load(false) }

let timer: ReturnType<typeof setTimeout> | undefined
watch(search, () => { clearTimeout(timer); timer = setTimeout(() => load(true), 300) })
watch([state, sourceIndex], () => load(true))
// Signed in to (or out of) a GitLab: list again with the new access.
watch(gitlabSignIns, () => load(true))
onMounted(() => load(true))
onUnmounted(() => { clearTimeout(timer); generation++ })

const labelStyle = (c?: string) => (c && /^[0-9a-f]{6}$/i.test(c) ? { borderColor: `#${c}` } : {})
</script>

<template>
  <div class="issues">
    <div class="head">
      <button class="close" type="button" :aria-label="t('issues.cancel.aria')" :title="t('common.cancel')" @click="emit('cancel')">✕</button>
      <h2>{{ t('issues.title') }}</h2>
      <p class="sub">
        {{ projectName }}<template v-if="meta"> · {{ meta.trackerName }} {{ meta.project }}</template>
        <template v-if="meta && meta.authenticated === false"> · <template v-if="meta.signInHost">{{ t('gitlab.anon') }}<template v-if="canSignInToGitLab()"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(meta.signInHost)">{{ t('gitlab.signInShort') }}</button></template></template><template v-else><template v-for="(part, n) in t('issues.anon', { cmd: '\u0000' }).split('\u0000')" :key="n"><code v-if="n">{{ meta.signIn ?? 'gh auth login' }}</code>{{ part }}</template></template></template>
      </p>
      <div class="controls">
        <select v-if="sources.length > 1" v-model="sourceIndex" :aria-label="t('issues.source')">
          <option v-for="(s, i) in sources" :key="s.url" :value="i">{{ s.label }}</option>
        </select>
        <input v-model="search" type="search" :placeholder="t('issues.search')" :aria-label="t('issues.search')" />
        <select v-model="state" :aria-label="t('issues.state')">
          <option value="open">{{ t('issues.open') }}</option>
          <option value="closed">{{ t('issues.closed') }}</option>
          <option value="all">{{ t('issues.all') }}</option>
        </select>
      </div>
    </div>
    <div class="list" role="list">
      <p v-if="error" class="error" role="alert">{{ error }}<template v-if="errorSignIn"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(errorSignIn)">{{ t('gitlab.signInShort') }}</button></template></p>
      <div v-for="i in issues" :key="i.id" class="issue" role="listitem">
        <button class="fix" @click="emit('pick', i)">{{ t('issues.fix') }}</button>
        <div class="main">
          <a :href="i.url" target="_blank" rel="noopener noreferrer" class="title">
            <span class="key">{{ i.key }}</span> {{ i.title }}&nbsp;<ExternalLinkIcon class="external" />
          </a>
          <div class="meta">
            <span v-if="i.state === 'closed'" class="closed">{{ t('issues.closedBadge') }}</span>
            <span v-for="l in i.labels" :key="l.name" class="label" :style="labelStyle(l.color)">{{ l.name }}</span>
            <span>{{ i.author ? `${i.author} · ` : '' }}{{ t('issues.updated', { ago: ago(i.updatedAt) }) }}<template v-if="i.comments"> · {{ t('issues.comments', { n: i.comments }) }}</template></span>
          </div>
        </div>
      </div>
      <p v-if="loading" class="empty">{{ t('common.loading') }}</p>
      <p v-else-if="!error && !issues.length" class="empty">{{ t('issues.none') }}</p>
      <button v-if="hasMore && !loading" class="plain more" @click="more">{{ t('issues.more') }}</button>
    </div>
  </div>
</template>

<style scoped>
.issues { display: flex; flex-direction: column; height: 100%; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.sub { margin: 0 0 10px; color: var(--fg-dim); font-size: 0.923rem; }
.controls { display: flex; gap: 8px; }
input, select, button { font: inherit; padding: 4px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
input { flex: 1; min-width: 0; }
button { cursor: pointer; background: var(--bg-hover); }
button:hover { border-color: var(--c-running); }
.list { flex: 1; min-height: 0; overflow: auto; padding: 6px 20px 16px; }
.issue { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); }
.main { flex: 1; min-width: 0; }
.title { color: var(--fg); font-weight: 600; text-decoration: none; }
.title:hover { color: var(--c-running); text-decoration: underline; }
.key { color: var(--fg-dim); font-weight: 400; }
.external { vertical-align: -1px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 3px; font-size: 0.923rem; color: var(--fg-dim); }
.label { padding: 0 6px; border: 1px solid var(--border); border-radius: 10px; color: var(--fg); }
.closed { color: var(--c-error); }
.fix { flex: none; border-color: var(--c-running); color: var(--c-running); }
.more { margin-top: 10px; }
.empty { color: var(--fg-dim); }
.error { color: var(--c-error); }
button.link { padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; }
</style>
