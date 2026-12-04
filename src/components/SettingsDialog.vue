<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DEFAULT_EXPLAIN_PROMPT, DEFAULT_GIT_TARGET, DEFAULT_UPLOAD_PROMPT, prompts, theme, type PromptKey } from '../model/settings'
import { LOCALES, locale, t, type MessageKey } from '../i18n'
import { gitTargetChanged } from '../model/store'
import type { Project } from '../model/types'

const props = defineProps<{ open: boolean; project?: Project }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()

const sections: { id: string; label: MessageKey }[] = [
  { id: 'interface', label: 'settings.tab.interface' },
  { id: 'git', label: 'settings.tab.git' },
  { id: 'prompts', label: 'settings.tab.prompts' },
]

// The built-in upload/explain prompts are sent to the agent, so they stay in English and are not translated.
const entries = computed<{ key: PromptKey; label: string; multiline: boolean; hint: string; placeholder: string }[]>(() => [
  { key: 'upload', label: t('settings.prompt.upload'), multiline: false, hint: t('settings.prompt.upload.hint'), placeholder: DEFAULT_UPLOAD_PROMPT },
  { key: 'explain', label: t('settings.prompt.explain'), multiline: true, hint: t('settings.prompt.explain.hint'), placeholder: DEFAULT_EXPLAIN_PROMPT },
  { key: 'instructions', label: t('settings.prompt.instructions'), multiline: true, hint: t('settings.prompt.instructions.hint'), placeholder: t('settings.prompt.instructions.placeholder') },
])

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
      <h2 id="settings-title">{{ t('settings.title') }}</h2>
      <div class="body">
        <div class="tabs" role="tablist" aria-orientation="vertical">
          <button
            v-for="s in sections" :key="s.id" role="tab" class="tab"
            :aria-selected="section === s.id" :class="{ active: section === s.id }"
            @click="section = s.id"
          >{{ t(s.label) }}</button>
        </div>
        <div class="panel" role="tabpanel">
          <fieldset v-if="section === 'interface'">
            <legend>{{ t('settings.appearance') }}</legend>
            <label><input v-model="theme" type="radio" name="theme" value="light"> {{ t('settings.light') }}</label>
            <label><input v-model="theme" type="radio" name="theme" value="dark"> {{ t('settings.dark') }}</label>
          </fieldset>
          <fieldset v-if="section === 'interface'">
            <legend>{{ t('settings.language') }}</legend>
            <select v-model="locale" :aria-label="t('settings.language.aria')">
              <option v-for="l in LOCALES" :key="l.code" :value="l.code">{{ l.name }}</option>
            </select>
          </fieldset>
          <fieldset v-if="section === 'git'">
            <legend>{{ t('settings.git.target') }}</legend>
            <label class="stack">
              <span class="hint">{{ t('settings.git.target.hint') }}</span>
              <input
                v-if="project" :aria-label="t('settings.git.target')" type="text" spellcheck="false" :placeholder="DEFAULT_GIT_TARGET"
                :value="project.gitTarget ?? ''" @input="project.gitTarget = ($event.target as HTMLInputElement).value || undefined; gitTargetChanged(project)"
              >
            </label>
            <p v-if="project" class="hint">{{ t('settings.git.project', { project: project.name }) }}</p>
            <p v-else class="hint">{{ t('settings.selectTaskGit') }}</p>
          </fieldset>
          <template v-if="section === 'prompts'">
            <fieldset v-for="e in entries" :key="e.key">
              <legend>{{ e.label }}</legend>
              <label class="stack">
                <span>{{ t('settings.allProjects') }} <span class="hint">— {{ e.hint }}</span></span>
                <textarea v-if="e.multiline" v-model="prompts[e.key]" :aria-label="t('settings.allProjectsAria', { label: e.label })" rows="4" spellcheck="true" :placeholder="e.placeholder" />
                <input v-else v-model="prompts[e.key]" :aria-label="t('settings.allProjectsAria', { label: e.label })" type="text" spellcheck="false" :placeholder="e.placeholder">
              </label>
              <template v-if="project">
                <label>
                  <input type="checkbox" :aria-label="t('settings.overrideAria', { label: e.label })" :checked="overridden(e.key)" @change="setOverride(e.key, ($event.target as HTMLInputElement).checked)">
                  {{ t('settings.override', { project: project.name }) }}
                </label>
                <textarea
                  v-if="e.multiline" :aria-label="t('settings.thisProjectAria', { label: e.label })" rows="3" spellcheck="true" :disabled="!overridden(e.key)"
                  :value="project.prompts?.[e.key] ?? ''" :placeholder="prompts[e.key] || e.placeholder" @input="setOverrideText(e.key, ($event.target as HTMLTextAreaElement).value)"
                />
                <input
                  v-else :aria-label="t('settings.thisProjectAria', { label: e.label })" type="text" spellcheck="false" :disabled="!overridden(e.key)"
                  :value="project.prompts?.[e.key] ?? ''" :placeholder="prompts[e.key] || e.placeholder" @input="setOverrideText(e.key, ($event.target as HTMLInputElement).value)"
                >
              </template>
              <p v-else class="hint">{{ t('settings.selectTask') }}</p>
            </fieldset>
          </template>
        </div>
      </div>
      <div class="buttons"><button autofocus @click="emit('close')">{{ t('common.close') }}</button></div>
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
input[type='text'], textarea, select { resize: vertical; font: inherit; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.buttons { display: flex; justify-content: flex-end; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
