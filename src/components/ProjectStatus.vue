<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectStats } from '../model/store'
import type { RepoStats } from '../platform'
import { t } from '../i18n'
import { ciTooltip } from '../model/ciTooltip'
import { canSignInToGitLab, openGitLabSignIn } from '../model/gitlab'

const props = defineProps<{ stats?: ProjectStats; supported: boolean }>()

const issues = computed(() => (props.stats?.issues === undefined ? undefined : t(props.stats.issues === 1 ? 'status.issues.one' : 'status.issues.many', { n: props.stats.issues })))
/** One repo's CI entry: its text, tooltip, verdict mark and link. */
function ciEntry(s: RepoStats | undefined) {
  if (!s || s.ciQueued === undefined || s.ciRunning === undefined) return undefined
  const busy = !!(s.ciRunning || s.ciQueued)
  const text = busy ? t('status.ci.running', { n: s.ciQueued ? `${s.ciRunning}+${s.ciQueued}` : s.ciRunning }) : t('status.ci.idle')
  const st = s.ciLatest?.state
  const verdict = busy ? undefined
    : st === 'passed' ? { mark: '✓', cls: 'pass', text: t('status.ci.passed') }
    : st === 'failed' ? { mark: '✗', cls: 'fail', text: s.ciLatest?.failedName ? t('status.ci.failedName', { name: s.ciLatest.failedName }) : t('status.ci.failed') }
    : undefined
  // The host gave a link we can open only if it is a plain web address.
  const url = s.ciLink && /^https?:\/\//.test(s.ciLink) ? s.ciLink : undefined
  const failed = !busy && st === 'failed'
    ? [s.ciLatest?.failedName ? t('status.ci.failedName', { name: s.ciLatest.failedName }) : t('status.ci.failed'), s.ciLatest?.failedUrl].filter(Boolean).join('\n')
    : undefined
  const title = [ciTooltip(s.ciLive), failed, url ?? s.ciRepo].filter(Boolean).join('\n') || undefined
  return { text, busy, verdict, url, title }
}
/** Origin's CI first, then upstream's after a slash when the project has both. */
const cis = computed(() => [ciEntry(props.stats), props.stats?.upstreamCi ? ciEntry(props.stats.upstreamCi) : undefined].filter((c): c is NonNullable<ReturnType<typeof ciEntry>> => !!c))
const ci = computed(() => cis.value[0]?.text)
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
      <a v-if="issues && issuesUrl" class="ci-link" :href="issuesUrl" :title="issuesUrl" target="_blank" rel="noopener noreferrer">{{ issues }}</a>
      <span v-else-if="issues">{{ issues }}</span>
      <span v-if="issues && ci" class="sep">·</span>
      <template v-for="(c, i) in cis" :key="i">
        <span v-if="i" class="sep">/</span>
        <a v-if="c.url" class="ci-link" :class="{ busy: c.busy }" :href="c.url" :title="c.title" target="_blank" rel="noopener noreferrer"><span v-if="c.verdict" class="verdict" :class="c.verdict.cls" :title="c.verdict.text" :aria-label="c.verdict.text" role="img">{{ c.verdict.mark }}</span>{{ c.text }}</a>
        <span v-else :class="{ busy: c.busy }" :title="c.title"><span v-if="c.verdict" class="verdict" :class="c.verdict.cls" :title="c.verdict.text" :aria-label="c.verdict.text" role="img">{{ c.verdict.mark }}</span>{{ c.text }}</span>
      </template>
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
