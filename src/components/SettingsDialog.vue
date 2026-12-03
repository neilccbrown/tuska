<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

watch(() => props.open, (open) => {
  if (open) dialog.value?.showModal()
  else if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="settings-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <h2 id="settings-title">Settings</h2>
      <p class="dim">There are no settings yet.</p>
      <div class="buttons"><button autofocus @click="emit('close')">Close</button></div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 420px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; }
h2 { margin: 0; font-size: 15px; }
p { margin: 0; }
.dim { color: var(--fg-dim); }
.buttons { display: flex; justify-content: flex-end; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
