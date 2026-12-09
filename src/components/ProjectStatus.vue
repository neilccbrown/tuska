<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectStats } from '../model/store'
import { t } from '../i18n'
import { ciTooltip } from '../model/ciTooltip'
import { canSignInToGitLab, openGitLabSignIn } from '../model/gitlab'

const props = defineProps<{ stats?: ProjectStats; supported: boolean }>()

const issues = computed(() => (props.stats?.issues === undefined ? undefined : t(props.stats.issues === 1 ? 'status.issues.one' : 'status.issues.many', { n: props.stats.issues })))
const ci = computed(() => {
  const s = props.stats
  if (!s || s.ciQueued === undefined || s.ciRunning === undefined) return undefined
  if (!s.ciQueued && !s.ciRunning) return t('status.ci.idle')
  return t('status.ci.running', { n: s.ciQueued ? `${s.ciRunning}+${s.ciQueued}` : s.ciRunning })
})
/** What is running and queued; hovering the CI text shows this instead of the line's tooltip. */
const ciTitle = computed(() => ciTooltip(props.stats?.ciLive))
/** Whether CI passed on the latest commit: a tick or a cross, or nothing while any CI is running or queued, or the verdict is unknown. */
const verdict = computed(() => {
  if (props.stats?.ciRunning || props.stats?.ciQueued) return undefined
  const st = props.stats?.ciLatest?.state
  if (st === 'passed') return { mark: '✓', cls: 'pass', text: t('status.ci.passed') }
  if (st === 'failed') return { mark: '✗', cls: 'fail', text: props.stats?.ciLatest?.failedName ? t('status.ci.failedName', { name: props.stats.ciLatest.failedName }) : t('status.ci.failed') }
  return undefined
})
/** The host gave a link we can open only if it is a plain web address. */
const ciUrl = computed(() => (props.stats?.ciLink && /^https?:\/\//.test(props.stats.ciLink) ? props.stats.ciLink : undefined))
const issuesUrl = computed(() => (props.stats?.issuesLink && /^https?:\/\//.test(props.stats.issuesLink) ? props.stats.issuesLink : undefined))
const problems = computed(() => Object.values(props.stats?.errors ?? {}).filter(Boolean))
/** A GitLab that could not be read without signing in (a private project), to offer signing in to. */
const signInHost = computed(() => {
  const s = props.stats
  return s?.signInHost && s.authenticated === false && (problems.value.length || s.failure) && canSignInToGitLab() ? s.signInHost : undefined
})
const title = computed(() => {
  const s = props.stats
  if (!s) return ''
  const lines = []
  if (s.issuesRepo) lines.push(`Issues: ${s.issuesRepo}${s.forge ? ` (${s.forge})` : ''}`)
  if (s.ciRepo) lines.push(`CI: ${s.ciRepo}${s.forge ? ` (${s.forge})` : ''}`)
  const stuck = (s.ciStale ?? []).map((r) => `Ignored: "${r.name}" has been ${r.status === 'queued' ? 'queued' : 'running'} since ${r.createdAt.slice(0, 10)} (stuck?)`)
  return [...lines, ...stuck, ...problems.value, s.failure].filter(Boolean).join('\n')
})
</script>

<template>
  <div v-if="supported && !stats?.unsupported" class="status" :class="{ stale: stats?.loading }" :title="title">
    <template v-if="!stats || (stats.loading && issues === undefined && ci === undefined)">{{ t('common.loading') }}</template>
    <template v-else>
      <a v-if="issues && issuesUrl" class="ci-link" :href="issuesUrl" target="_blank" rel="noopener noreferrer">{{ issues }}</a>
      <span v-else-if="issues">{{ issues }}</span>
      <span v-if="issues && ci" class="sep">·</span>
      <a v-if="ci && ciUrl" class="ci-link" :class="{ busy: stats?.ciRunning || stats?.ciQueued }" :href="ciUrl" :title="ciTitle" target="_blank" rel="noopener noreferrer"><span v-if="verdict" class="verdict" :class="verdict.cls" :title="verdict.text" :aria-label="verdict.text" role="img">{{ verdict.mark }}</span>{{ ci }}</a>
      <span v-else-if="ci" :class="{ busy: stats?.ciRunning || stats?.ciQueued }" :title="ciTitle"><span v-if="verdict" class="verdict" :class="verdict.cls" :title="verdict.text" :aria-label="verdict.text" role="img">{{ verdict.mark }}</span>{{ ci }}</span>
      <span v-if="problems.length || stats?.failure" class="warn">{{ issues || ci ? t('status.partial') : t('status.unavailable') }}</span>
      <button v-if="signInHost" type="button" class="sign-in" data-testid="gitlab-sign-in-status" @click="openGitLabSignIn(signInHost)">{{ t('gitlab.signInShort') }}</button>
    </template>
  </div>
</template>

<style scoped>
.status { padding: 0 10px 4px 30px; font-size: 0.846rem; color: var(--fg-dim); display: flex; gap: 5px; flex-wrap: wrap; }
.stale { opacity: .7; }
:root:is([data-theme='dark'], [data-theme='vdu']) .stale { opacity: .9; }
.ci-link { color: inherit; text-decoration: none; }
.ci-link:hover { text-decoration: underline; }
.busy { color: var(--c-running); }
.verdict { margin-right: 4px; font-weight: 700; }
.pass { color: var(--c-done); }
.fail { color: var(--c-error); }
.warn { color: var(--c-await-text); }
.sign-in { font: inherit; padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; cursor: pointer; }
</style>
