<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { isValidGitUrl } from '../model/git'

const props = defineProps<{
  open: boolean
  /** Present when editing an existing project. */
  editing?: { gitUrl: string; upstreamUrl?: string; devCommand?: string }
  /** Origin URLs already used by other projects. */
  existingUrls: string[]
}>()
const emit = defineEmits<{ save: [gitUrl: string, upstreamUrl: string | undefined, devCommand: string]; cancel: [] }>()

const dialog = ref<HTMLDialogElement>()
const originInput = ref<HTMLInputElement>()
const origin = ref('')
const upstream = ref('')
const devCommand = ref('')

const o = computed(() => origin.value.trim())
const u = computed(() => upstream.value.trim())
const originError = computed(() => {
  if (!o.value) return ''
  if (!isValidGitUrl(o.value)) return 'Enter a Git URL, e.g. https://github.com/owner/repo.git'
  if (props.existingUrls.includes(o.value)) return 'This project has already been added'
  return ''
})
const upstreamError = computed(() => (u.value && !isValidGitUrl(u.value) ? 'Enter a Git URL, or leave blank' : ''))
const canSubmit = computed(() => !!o.value && !originError.value && !upstreamError.value)

watch(() => props.open, async (open) => {
  if (open) {
    origin.value = props.editing?.gitUrl ?? ''
    upstream.value = props.editing?.upstreamUrl ?? ''
    devCommand.value = props.editing?.devCommand ?? ''
    dialog.value?.showModal()
    await nextTick()
    originInput.value?.select()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

function submit() {
  if (canSubmit.value) emit('save', o.value, u.value || undefined, devCommand.value.trim())
}
</script>

<template>
  <dialog ref="dialog" @cancel.prevent="emit('cancel')" @click.self="emit('cancel')">
    <form @submit.prevent="submit">
      <h2>{{ editing ? 'Edit project' : 'New project' }}</h2>
      <label>
        Origin repository URL
        <input ref="originInput" v-model="origin" type="text" spellcheck="false" autocomplete="off" placeholder="https://github.com/owner/repo.git" />
        <span class="help">Tasks are cloned from here, and CI status is read from here.</span>
      </label>
      <p class="error">{{ originError }}</p>
      <label>
        Upstream repository URL <span class="opt">(optional)</span>
        <input v-model="upstream" type="text" spellcheck="false" autocomplete="off" placeholder="Same as origin" />
        <span class="help">Open issues are counted here. Set this if you work on a fork and issues live in the original repository.</span>
      </label>
      <p class="error">{{ upstreamError }}</p>
      <label>
        Dev server command <span class="opt">(optional)</span>
        <input v-model="devCommand" type="text" spellcheck="false" autocomplete="off" placeholder="npm run dev" />
        <span class="help">Started in each new task's checkout, on that task's own port. Leave blank to be asked when the first task is created.</span>
      </label>
      <p v-if="editing" class="help">Existing task checkouts are not changed; new tasks use these URLs.</p>
      <div class="buttons">
        <button type="button" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="primary" :disabled="!canSubmit">{{ editing ? 'Save' : 'Add project' }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 500px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
form { padding: 16px 20px; display: flex; flex-direction: column; gap: 6px; }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
label { display: flex; flex-direction: column; gap: 6px; color: var(--fg); }
.opt, .help { color: var(--fg-dim); font-size: 0.923rem; }
p.help { margin: 0; }
input { font: inherit; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
input:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
.error { margin: 0; min-height: 1.2em; color: var(--c-error); font-size: 0.923rem; }
.buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.primary { background: var(--c-running); border-color: var(--c-running); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
</style>
