<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DEFAULT_EXPLAIN_PROMPT, DEFAULT_UPLOAD_PROMPT, prompts, theme, type PromptKey } from '../model/settings'
import type { Project } from '../model/types'

const props = defineProps<{ open: boolean; project?: Project }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

const sections = [{ id: 'interface', label: 'Interface' }, { id: 'prompts', label: 'Prompts' }]

const entries: { key: PromptKey; label: string; multiline: boolean; hint: string; placeholder: string }[] = [
  { key: 'upload', label: 'Upload button prompt', multiline: false, hint: 'Sent when you press Upload.', placeholder: DEFAULT_UPLOAD_PROMPT },
  { key: 'explain', label: 'Explain button prompt', multiline: true, hint: 'Given to a separate agent session when you press Explain. Leave blank for the built-in prompt.', placeholder: DEFAULT_EXPLAIN_PROMPT },
  { key: 'instructions', label: 'Additional instructions', multiline: true, hint: 'Added to the system prompt of every agent run.', placeholder: 'e.g. Use British spelling.' },
]

const overridden = (key: PromptKey) => props.project?.prompts?.[key] !== undefined
function setOverride(key: PromptKey, on: boolean) {
  const p = props.project
  if (!p) return
  if (on) p.prompts = { ...p.prompts, [key]: prompts.value[key] }
  else if (p.prompts) { delete p.prompts[key]; if (!Object.keys(p.prompts).length) p.prompts = undefined }
}
function setOverrideText(key: PromptKey, text: string) {
  if (props.project) props.project.prompts = { ...props.project.prompts, [key]: text }
}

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
          <template v-if="section === 'prompts'">
            <fieldset v-for="e in entries" :key="e.key">
              <legend>{{ e.label }}</legend>
              <label class="stack">
                <span>All projects <span class="hint">— {{ e.hint }}</span></span>
                <textarea v-if="e.multiline" v-model="prompts[e.key]" :aria-label="`${e.label} (all projects)`" rows="4" spellcheck="true" :placeholder="e.placeholder" />
                <input v-else v-model="prompts[e.key]" :aria-label="`${e.label} (all projects)`" type="text" spellcheck="false" :placeholder="e.placeholder">
              </label>
              <template v-if="project">
                <label>
                  <input type="checkbox" :aria-label="`Override ${e.label} in this project`" :checked="overridden(e.key)" @change="setOverride(e.key, ($event.target as HTMLInputElement).checked)">
                  Override in this project: {{ project.name }}
                </label>
                <textarea
                  v-if="e.multiline" :aria-label="`${e.label} for this project`" rows="3" spellcheck="true" :disabled="!overridden(e.key)"
                  :value="project.prompts?.[e.key] ?? ''" :placeholder="prompts[e.key] || e.placeholder" @input="setOverrideText(e.key, ($event.target as HTMLTextAreaElement).value)"
                />
                <input
                  v-else :aria-label="`${e.label} for this project`" type="text" spellcheck="false" :disabled="!overridden(e.key)"
                  :value="project.prompts?.[e.key] ?? ''" :placeholder="prompts[e.key] || e.placeholder" @input="setOverrideText(e.key, ($event.target as HTMLInputElement).value)"
                >
              </template>
              <p v-else class="hint">Select a task to override this for its project.</p>
            </fieldset>
          </template>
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
h2 { margin: 0; font-size: 1.154rem; }
.body { display: flex; gap: 16px; min-height: 180px; }
.tabs { flex: none; width: 130px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--border); padding-right: 10px; }
.tab { text-align: left; border: 0; background: transparent; }
.tab:hover { background: var(--bg-hover); }
.tab.active { background: var(--bg-selected); }
.panel { flex: 1; display: flex; flex-direction: column; gap: 14px; max-height: 60vh; overflow: auto; }
fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
legend { padding: 0; margin-bottom: 8px; font-weight: 600; }
label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.stack { flex-direction: column; align-items: stretch; cursor: default; }
.hint { margin: 0; color: var(--fg-dim); }
input[type='text'], textarea { resize: vertical; font: inherit; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.buttons { display: flex; justify-content: flex-end; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
