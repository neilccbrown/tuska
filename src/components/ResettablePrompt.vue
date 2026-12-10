<script setup lang="ts">
import { ref, watch } from 'vue'
import { t } from '../i18n'

/**
 * An editable prompt that starts out as the built-in text. The model is the user's own wording, with blank meaning
 * "the built-in text" (so it keeps following the built-in text if that changes). Reset is enabled once the text differs from it.
 */
const props = defineProps<{ modelValue?: string; defaultText: string; label: string; rows?: number; disabled?: boolean; testid?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const draft = ref(props.modelValue || props.defaultText)
// Follow outside changes (a reset elsewhere, imported settings), but leave an emptied box alone while it is being edited.
watch(() => [props.modelValue, props.defaultText] as const, ([value, fallback]) => {
  if (value ? value !== draft.value : draft.value !== '') draft.value = value || fallback
})

function onInput(e: Event) {
  draft.value = (e.target as HTMLTextAreaElement).value
  emit('update:modelValue', draft.value === props.defaultText ? '' : draft.value)
}
function reset() {
  draft.value = props.defaultText
  emit('update:modelValue', '')
}
</script>

<template>
  <div class="prompt-edit">
    <div class="prompt-edit-buttons">
      <button type="button" :data-testid="testid ? `${testid}-reset` : undefined" :disabled="disabled || draft === defaultText" @click="reset">{{ t('settings.prompt.reset') }}</button>
    </div>
    <textarea :value="draft" :aria-label="label" :rows="rows ?? 10" spellcheck="true" :disabled="disabled" @input="onInput" />
  </div>
</template>

<style scoped>
.prompt-edit { display: flex; gap: 8px; align-items: flex-start; }
.prompt-edit-buttons { flex: none; display: flex; flex-direction: column; gap: 4px; }
.prompt-edit textarea { flex: 1; min-width: 0; resize: vertical; font: inherit; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.prompt-edit button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.prompt-edit button:disabled { opacity: 0.5; cursor: not-allowed; }
.prompt-edit textarea:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
