<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { DEFAULT_GIT_URL, isValidGitUrl } from '../model/git'

const props = defineProps<{ open: boolean; existingUrls: string[] }>()
const emit = defineEmits<{ create: [gitUrl: string]; cancel: [] }>()

const dialog = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
const url = ref(DEFAULT_GIT_URL)

const trimmed = computed(() => url.value.trim())
const error = computed(() => {
  if (!trimmed.value) return ''
  if (!isValidGitUrl(trimmed.value)) return 'Enter a Git URL, e.g. https://github.com/owner/repo.git'
  if (props.existingUrls.includes(trimmed.value)) return 'This project has already been added'
  return ''
})
const canSubmit = computed(() => !!trimmed.value && !error.value)

watch(() => props.open, async (open) => {
  if (open) {
    url.value = DEFAULT_GIT_URL
    dialog.value?.showModal()
    await nextTick()
    input.value?.select()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

function submit() {
  if (canSubmit.value) emit('create', trimmed.value)
}
</script>

<template>
  <dialog ref="dialog" @cancel.prevent="emit('cancel')" @click.self="emit('cancel')">
    <form @submit.prevent="submit">
      <h2>New project</h2>
      <label>
        Git repository URL
        <input ref="input" v-model="url" type="text" spellcheck="false" autocomplete="off" />
      </label>
      <p class="error">{{ error }}</p>
      <div class="buttons">
        <button type="button" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="primary" :disabled="!canSubmit">Add project</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 460px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
form { padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; }
h2 { margin: 0; font-size: 15px; }
label { display: flex; flex-direction: column; gap: 6px; color: var(--fg-dim); }
input { font: inherit; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
input:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
.error { margin: 0; min-height: 1.3em; color: var(--c-error); font-size: 12px; }
.buttons { display: flex; justify-content: flex-end; gap: 8px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.primary { background: var(--c-running); border-color: var(--c-running); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
</style>
