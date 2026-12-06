<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { ChatMessage } from '../../model/types'
import { t } from '../../i18n'
import { buildAnswers, parseQuestions, type Choice } from '../../model/questions'

type Approval = Extract<ChatMessage, { kind: 'approval' }>
const props = defineProps<{ item: Approval }>()
const emit = defineEmits<{ decide: [mode: { answers: Record<string, string> } | 'deny'] }>()

const questions = computed(() => parseQuestions(props.item.input))
const choices = reactive<Choice[]>(questions.value.map(() => ({ picked: [], other: '' })))
const answers = computed(() => buildAnswers(questions.value, choices))
const root = ref<HTMLElement>()
const uid = props.item.id

// The agent is blocked on this, so move keyboard focus to the first choice as it appears.
onMounted(() => { if (props.item.state === 'pending') root.value?.querySelector<HTMLElement>('input')?.focus() })

function pick(i: number, label: string, multi: boolean, on: boolean) {
  const c = choices[i]
  c.picked = multi ? (on ? [...c.picked.filter((x) => x !== label), label] : c.picked.filter((x) => x !== label)) : (on ? [label] : [])
  if (!multi && on) c.other = ''
}
function typeOther(i: number, multi: boolean, text: string) {
  const c = choices[i]
  c.other = text
  if (!multi && text) c.picked = [] // a typed answer replaces a picked option
}
function submit() { if (answers.value) emit('decide', { answers: answers.value }) }
</script>

<template>
  <form ref="root" class="questions" :class="item.state" @submit.prevent="submit">
    <template v-if="item.state === 'pending'">
      <fieldset v-for="(q, i) in questions" :key="i">
        <legend><span v-if="q.header" class="chip">{{ q.header }}</span> {{ q.question }}</legend>
        <span v-if="q.multiSelect" class="hint">{{ t('question.any') }}</span>
        <label v-for="o in q.options" :key="o.label" class="opt">
          <input
            :type="q.multiSelect ? 'checkbox' : 'radio'" :name="`q-${uid}-${i}`"
            :checked="choices[i].picked.includes(o.label)"
            @change="pick(i, o.label, q.multiSelect, ($event.target as HTMLInputElement).checked)"
          />
          <span><b>{{ o.label }}</b><span v-if="o.description" class="desc"> — {{ o.description }}</span></span>
        </label>
        <label class="other">
          <span>{{ t('question.other') }}</span>
          <input type="text" spellcheck="true" autocomplete="off" :aria-label="t('question.otherFor', { question: q.question })" :value="choices[i].other" @input="typeOther(i, q.multiSelect, ($event.target as HTMLInputElement).value)" />
        </label>
      </fieldset>
      <p v-if="!questions.length" class="hint">{{ t('question.unsupported') }}</p>
      <div class="buttons">
        <button type="submit" class="primary" data-allow :disabled="!answers">{{ t('question.send') }}</button>
        <button type="button" class="deny" data-deny @click="emit('decide', 'deny')">{{ t('question.skip') }}</button>
      </div>
    </template>
    <template v-else>
      <p v-if="item.state === 'denied'" class="dim">{{ t('question.skipped') }}</p>
      <p v-else-if="item.state === 'cancelled'" class="dim">{{ t('approval.cancelled') }}</p>
      <dl v-else>
        <template v-for="q in questions" :key="q.question">
          <dt>{{ q.question }}</dt>
          <dd>{{ item.answers?.[q.question] ?? '' }}</dd>
        </template>
      </dl>
    </template>
  </form>
</template>

<style scoped>
.questions { padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.questions.pending { background: color-mix(in srgb, var(--c-await) 12%, transparent); }
fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
legend { padding: 0; font-weight: 600; margin-bottom: 4px; }
.chip { display: inline-block; padding: 0 7px; border: 1px solid var(--border); border-radius: 999px; font-size: 0.846rem; font-weight: 400; color: var(--fg-dim); }
.hint, .desc, .dim { color: var(--fg-dim); font-weight: 400; }
.hint { font-size: 0.846rem; }
.opt { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; }
.opt input { flex: none; width: 24px; height: 24px; margin: 0; } /* 24px: the minimum touch target (WCAG 2.5.8) */
.other { display: flex; align-items: center; gap: 8px; }
.other input { flex: 1; min-width: 0; font: inherit; padding: 3px 6px; color: var(--fg); background: var(--bg); border: 1px solid var(--border); border-radius: 4px; }
dl { margin: 0; } dt { font-weight: 600; } dd { margin: 0 0 6px 0; color: var(--fg-dim); }
p { margin: 0; }
.buttons { display: flex; gap: 8px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--c-running); }
button:disabled { opacity: .5; cursor: default; }
button.primary { background: var(--c-running); border-color: var(--c-running); color: var(--on-accent); }
button.deny { color: var(--c-error); }
</style>
