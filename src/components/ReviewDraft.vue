<script setup lang="ts">
import { t } from '../i18n'
import { fileReviewDraft, removeReviewComment } from '../model/store'
import type { Task } from '../model/types'
import ExternalLinkIcon from './ExternalLinkIcon.vue'

/** The comments the agent proposed on a pull request, to send to GitHub as a draft (pending) review. */
const props = defineProps<{ task: Task }>()
const forge = () => (props.task.pullRequest?.forge === 'gitlab' ? 'GitLab' : 'GitHub')

async function send() {
  await fileReviewDraft(props.task)
  // Show the user the page where the pending review can be read, edited and submitted.
  const url = props.task.reviewDraft?.result?.pageUrl
  if (url) window.open(url, '_blank', 'noopener,noreferrer')
}
</script>

<template>
  <section v-if="task.reviewDraft && task.pullRequest" class="review-draft" data-testid="review-draft" :aria-label="t('review.region')">
    <h3>{{ t('review.title', { pr: task.pullRequest.key }) }} · {{ t('review.count', { n: task.reviewDraft.comments.length }) }}</h3>
    <p class="hint">{{ t('review.hint') }}</p>
    <p v-if="task.reviewDraft.summary" class="summary"><strong>{{ t('review.summary') }}:</strong> {{ task.reviewDraft.summary }}</p>
    <ul v-if="task.reviewDraft.comments.length">
      <li v-for="(c, i) in task.reviewDraft.comments" :key="`${c.path}:${c.line}:${i}`">
        <div class="where"><code>{{ c.path }}:{{ c.line }}</code>
          <button v-if="task.reviewDraft.state !== 'filed'" type="button" class="remove" :disabled="task.reviewDraft.state === 'filing'" :aria-label="t('review.remove', { where: `${c.path}:${c.line}` })" :title="t('review.remove.title')" @click="removeReviewComment(task, i)">×</button>
        </div>
        <p>{{ c.body }}</p>
      </li>
    </ul>
    <p v-if="task.reviewDraft.error" class="error" role="alert">{{ task.reviewDraft.error }}</p>
    <div v-if="task.reviewDraft.state === 'filed' && task.reviewDraft.result" class="filed" role="status">
      <strong>{{ t('review.filed', { forge: forge() }) }}</strong>
      <span v-if="task.reviewDraft.result.unplaced"> {{ t('review.filed.unplaced', { n: task.reviewDraft.result.unplaced }) }}</span>
      <a :href="task.reviewDraft.result.pageUrl" target="_blank" rel="noopener noreferrer">{{ t('review.open', { forge: forge() }) }}&nbsp;<ExternalLinkIcon class="external" /></a>
    </div>
    <button v-else type="button" class="send" data-testid="review-send" :disabled="task.reviewDraft.state === 'filing' || (!task.reviewDraft.comments.length && !task.reviewDraft.summary)" @click="send">
      {{ task.reviewDraft.state === 'filing' ? t('review.sending') : t('review.send', { forge: forge() }) }}
    </button>
  </section>
</template>

<style scoped>
.review-draft { flex: none; padding: 10px 14px; border: 1px solid var(--c-running); border-radius: 6px; display: flex; flex-direction: column; gap: 6px; }
h3 { margin: 0; font-size: 1rem; }
.hint, .summary { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
.summary { color: var(--fg); overflow-wrap: anywhere; }
ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
li { padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; }
li p { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.where { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
code { font-size: 0.846rem; overflow-wrap: anywhere; }
.remove { padding: 0 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; font: inherit; }
.send { align-self: flex-start; font: inherit; padding: 4px 12px; border: 1px solid var(--c-running); border-radius: 4px; background: var(--bg-hover); color: var(--c-running); cursor: pointer; }
.send:disabled, .remove:disabled { opacity: 0.5; cursor: not-allowed; }
.error { margin: 0; color: var(--c-error); overflow-wrap: anywhere; }
.filed a { color: var(--c-running); margin-left: 8px; }
.external { vertical-align: -1px; }
</style>
