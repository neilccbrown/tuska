<script setup lang="ts">
import { ref, watch } from 'vue'
import { theme } from '../model/settings'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

const sections = [{ id: 'interface', label: 'Interface' }]
const section = ref('interface')

watch(() => props.open, (open) => {
  if (open) dialog.value?.showModal()
  else if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="settings-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <h2 id="settings-title">Settings</h2>
      <div class="body">
        <div class="tabs" role="tablist" aria-orientation="vertical">
          <button
            v-for="s in sections" :key="s.id" role="tab" class="tab"
            :aria-selected="section === s.id" :class="{ active: section === s.id }"
            @click="section = s.id"
          >{{ s.label }}</button>
        </div>
        <div class="panel" role="tabpanel">
          <fieldset v-if="section === 'interface'">
            <legend>Appearance</legend>
            <label><input v-model="theme" type="radio" name="theme" value="light"> Light mode</label>
            <label><input v-model="theme" type="radio" name="theme" value="dark"> Dark mode</label>
          </fieldset>
        </div>
      </div>
      <div class="buttons"><button autofocus @click="emit('close')">Close</button></div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 560px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
h2 { margin: 0; font-size: 18px; }
.body { display: flex; gap: 16px; min-height: 180px; }
.tabs { flex: none; width: 130px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--border); padding-right: 10px; }
.tab { text-align: left; border: 0; background: transparent; }
.tab:hover { background: var(--bg-hover); }
.tab.active { background: var(--bg-selected); }
.panel { flex: 1; }
fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
legend { padding: 0; margin-bottom: 8px; font-weight: 600; }
label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.buttons { display: flex; justify-content: flex-end; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
