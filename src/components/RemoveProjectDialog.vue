<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { t } from '../i18n'

const props = defineProps<{ open: boolean; projectName: string }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
/** Stage 1 warns; stage 2 asks "are you absolutely sure", with the buttons the other way round. */
const stage = ref<1 | 2>(1)
const dialog = ref<HTMLDialogElement>()
const cancelButton = ref<HTMLButtonElement>()

const focusCancel = () => nextTick(() => cancelButton.value?.focus())

watch(() => props.open, (open) => {
  if (open) { stage.value = 1; dialog.value?.showModal(); void focusCancel() }
  else if (dialog.value?.open) dialog.value.close()
})
watch(stage, () => void focusCancel())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="remove-title" @cancel.prevent="emit('cancel')" @click.self="emit('cancel')">
    <div class="box" data-testid="remove-project-dialog" :data-stage="stage">
      <h2 id="remove-title">{{ stage === 1 ? t('remove.title', { project: projectName }) : t('remove.sure.title') }}</h2>
      <p class="warn">{{ stage === 1 ? t('remove.warn') : t('remove.sure.warn', { project: projectName }) }}</p>
      <div v-if="stage === 1" class="buttons">
        <button ref="cancelButton" autofocus @click="emit('cancel')">{{ t('common.cancel') }}</button>
        <button class="danger" data-testid="remove-continue" @click="stage = 2">{{ t('remove.continue') }}</button>
      </div>
      <div v-else class="buttons">
        <button class="danger" data-testid="remove-confirm" @click="emit('confirm')">{{ t('remove.final') }}</button>
        <button ref="cancelButton" autofocus @click="emit('cancel')">{{ t('common.cancel') }}</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 460px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; }
h2 { margin: 0; font-size: 1.154rem; }
p { margin: 0; }
.warn { color: var(--c-await-text); font-weight: 600; }
.buttons { display: flex; justify-content: flex-end; gap: 8px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.danger { background: var(--c-error); border-color: var(--c-error); color: var(--on-accent); }
</style>
