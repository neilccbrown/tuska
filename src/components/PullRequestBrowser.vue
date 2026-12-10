<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { platform, type PullRequest, type PullRequestList } from '../platform'
import ExternalLinkIcon from './ExternalLinkIcon.vue'
import { ago } from '../model/ago'
import { canSignInToGitLab, gitlabSignIns, openGitLabSignIn, signInHostIn } from '../model/gitlab'

/** Repositories whose pull requests can be browsed, default first (upstream when the project has one, else origin). */
const props = defineProps<{ sources: { label: string; url: string }[]; projectName: string }>()
const emit = defineEmits<{ pick: [pr: PullRequest]; cancel: [] }>()

type State = 'open' | 'closed' | 'all'
const sourceIndex = ref(0)
const search = ref('')
const state = ref<State>('open')
const pulls = ref<PullRequest[]>([])
const meta = ref<Pick<PullRequestList, 'forgeName' | 'project' | 'authenticated' | 'signIn' | 'signInHost' | 'viewer'>>()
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
  if (reset) { page.value = 1; pulls.value = []; hasMore.value = false }
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listPullRequests({ repoUrl: props.sources[sourceIndex.value].url, search: search.value, state: state.value, page: page.value })
    if (mine !== generation) return
    pulls.value = reset ? list.pulls : [...pulls.value, ...list.pulls]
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
  <div class="pulls">
    <div class="head">
      <button class="close" type="button" :aria-label="t('issues.cancel.aria')" :title="t('common.cancel')" @click="emit('cancel')">✕</button>
      <h2>{{ t('pulls.title') }}</h2>
      <p class="sub">
        {{ projectName }}<template v-if="meta"> · {{ meta.forgeName }} {{ meta.project }}</template>
        <template v-if="meta && meta.authenticated === false"> · <template v-if="meta.signInHost">{{ t('gitlab.anon') }}<template v-if="canSignInToGitLab()"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(meta.signInHost)">{{ t('gitlab.signInShort') }}</button></template></template><template v-else><template v-for="(part, n) in t('issues.anon', { cmd: '\u0000' }).split('\u0000')" :key="n"><code v-if="n">{{ meta.signIn ?? 'gh auth login' }}</code>{{ part }}</template></template></template>
      </p>
      <div class="controls">
        <select v-if="sources.length > 1" v-model="sourceIndex" :aria-label="t('pulls.source')">
          <option v-for="(s, i) in sources" :key="s.url" :value="i">{{ s.label }}</option>
        </select>
        <input v-model="search" type="search" :placeholder="t('pulls.search')" :aria-label="t('pulls.search')" />
        <select v-model="state" :aria-label="t('pulls.state')">
          <option value="open">{{ t('issues.open') }}</option>
          <option value="closed">{{ t('issues.closed') }}</option>
          <option value="all">{{ t('issues.all') }}</option>
        </select>
      </div>
    </div>
    <div class="list" role="list">
      <p v-if="error" class="error" role="alert">{{ error }}<template v-if="errorSignIn"> <button type="button" class="link" data-testid="gitlab-sign-in-list" @click="openGitLabSignIn(errorSignIn)">{{ t('gitlab.signInShort') }}</button></template></p>
      <div v-for="p in pulls" :key="p.id" class="pull" :class="{ mine: p.assignedToMe }" role="listitem">
        <button class="review" @click="emit('pick', p)">{{ t('pulls.review') }}</button>
        <div class="main">
          <a :href="p.url" target="_blank" rel="noopener noreferrer" class="title">
            <span class="key">{{ p.key }}</span> {{ p.title }}&nbsp;<ExternalLinkIcon class="external" />
          </a>
          <div class="meta">
            <span v-if="p.assignedToMe" class="assigned">{{ t('pulls.assignedToYou') }}</span>
            <span v-if="p.draft" class="badge">{{ t('pulls.draft') }}</span>
            <span v-if="p.state === 'merged'" class="badge">{{ t('pulls.merged') }}</span>
            <span v-else-if="p.state === 'closed'" class="closed">{{ t('issues.closedBadge') }}</span>
            <span v-for="l in p.labels" :key="l.name" class="label" :style="labelStyle(l.color)">{{ l.name }}</span>
            <span>{{ p.author ? `${p.author} · ` : '' }}{{ t('issues.updated', { ago: ago(p.updatedAt) }) }}<template v-if="p.comments"> · {{ t('issues.comments', { n: p.comments }) }}</template><template v-if="p.assignees.length && !p.assignedToMe"> · {{ t('pulls.assignedTo', { who: p.assignees.join(', ') }) }}</template></span>
          </div>
        </div>
      </div>
      <p v-if="loading" class="empty">{{ t('common.loading') }}</p>
      <p v-else-if="!error && !pulls.length" class="empty">{{ t('pulls.none') }}</p>
      <button v-if="hasMore && !loading" class="plain more" @click="more">{{ t('issues.more') }}</button>
    </div>
  </div>
</template>

<style scoped>
.pulls { display: flex; flex-direction: column; height: 100%; }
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
.pull { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); }
.main { flex: 1; min-width: 0; }
.title { color: var(--fg); font-weight: 400; text-decoration: none; }
.mine .title { font-weight: 700; }
.title:hover { color: var(--c-running); text-decoration: underline; }
.key { color: var(--fg-dim); font-weight: 400; }
.external { vertical-align: -1px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 3px; font-size: 0.923rem; color: var(--fg-dim); }
.assigned { color: var(--fg); font-weight: 700; }
.badge { padding: 0 6px; border: 1px solid var(--border); border-radius: 10px; }
.label { padding: 0 6px; border: 1px solid var(--border); border-radius: 10px; color: var(--fg); }
.closed { color: var(--c-error); }
.review { flex: none; border-color: var(--c-running); color: var(--c-running); }
.more { margin-top: 10px; }
.empty { color: var(--fg-dim); }
.error { color: var(--c-error); }
button.link { padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; }
</style>
