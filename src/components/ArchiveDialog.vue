<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RepoState } from '../platform'

const props = defineProps<{ open: boolean; taskName: string; state?: RepoState; error?: string }>()
const emit = defineEmits<{ confirm: [deleteCopy: boolean]; cancel: [] }>()
const deleteCopy = ref(false)
const dialog = ref<HTMLDialogElement>()

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
const problems = computed(() => {
  const s = props.state
  if (!s) return []
  const out: string[] = []
  if (s.uncommitted) out.push(`${plural(s.uncommitted, 'file')} with uncommitted changes (including new, untracked files)`)
  if (s.unpushed) out.push(`${plural(s.unpushed, 'commit')} not pushed to any remote`)
  if (s.stashes) out.push(`${plural(s.stashes, 'stash', 'stashes')}`)
  return out
})

watch(() => props.open, (open) => {
  if (open) { deleteCopy.value = false; dialog.value?.showModal() }
  else if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" @cancel.prevent="emit('cancel')" @click.self="emit('cancel')">
    <div class="box">
      <h2>Archive {{ taskName }}?</h2>
      <template v-if="error">
        <p class="warn">Couldn't check this task's checkout for unsaved work:</p>
        <pre>{{ error }}</pre>
      </template>
      <template v-else>
        <p class="warn">This task has work that exists only in its local checkout:</p>
        <ul><li v-for="p in problems" :key="p">{{ p }}</li></ul>
      </template>
      <label class="opt"><input v-model="deleteCopy" type="checkbox" /> Also delete the working copy (this work will be lost for good)</label>
      <p class="dim">Archiving keeps the transcript, and by default the working copy stays on disk. Tasks with nothing unsaved have their working copy deleted automatically.</p>
      <div class="buttons">
        <button autofocus @click="emit('cancel')">Cancel</button>
        <button class="danger" @click="emit('confirm', deleteCopy)">Archive anyway</button>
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
.warn { color: var(--c-await); font-weight: 600; }
.opt { display: flex; gap: 6px; align-items: flex-start; }
.dim { color: var(--fg-dim); font-size: 0.923rem; }
ul { margin: 0; padding-left: 20px; }
pre { margin: 0; white-space: pre-wrap; font-size: 0.923rem; color: var(--c-error); }
.buttons { display: flex; justify-content: flex-end; gap: 8px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.danger { background: var(--c-error); border-color: var(--c-error); color: #fff; }
</style>
