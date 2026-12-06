<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { aiDefaults, defaultHarness, harnessFor, autoFetchMinutes, DEFAULT_AUTO_FETCH_MINUTES, DEFAULT_GIT_TARGET, DEFAULT_UPLOAD_PROMPT, defaultEffortLabel, defaultModelLabel, EFFORT_CHOICES, MODEL_CHOICES, prompts, engagePrompts, ENGAGE_INSTRUCTIONS_KEY, soundOnFinish, theme, tools, validMinutes, type AiChoice, type PromptKey } from '../model/settings'
import { LOCALES, locale, t, type MessageKey } from '../i18n'
import { HARNESS_IDS, harnessLabel } from '../model/harness'
import { ENGAGE_INSTRUCTIONS, ENGAGE_STARTERS } from '../model/engage'
import { gitTargetChanged, setDevCommand, setRunCommand } from '../model/store'
import { telemetryEnabled } from '../model/telemetry'
import type { HarnessId } from '../../electron/agentEvents'
import type { Project } from '../model/types'

const props = defineProps<{ open: boolean; project?: Project; /** The tab to open on; the first when absent. */ section?: string }>()
const emit = defineEmits<{ close: []; shortcuts: [] }>()
const dialog = ref<HTMLDialogElement>()

// Without a project this is the global dialog (the cog at the bottom left); with one it holds that project's overrides.
const sections = computed<{ id: string; label: MessageKey }[]>(() => props.project
  ? [{ id: 'git', label: 'settings.tab.git' }, { id: 'ai', label: 'settings.tab.ai' }, { id: 'prompts', label: 'settings.tab.prompts' }, { id: 'tools', label: 'settings.tab.tools' }]
  : [{ id: 'interface', label: 'settings.tab.interface' }, { id: 'git', label: 'settings.tab.git' }, { id: 'ai', label: 'settings.tab.ai' }, { id: 'prompts', label: 'settings.tab.prompts' }, { id: 'engage', label: 'settings.tab.engage' }, { id: 'tools', label: 'settings.tab.tools' }, { id: 'telemetry', label: 'settings.tab.telemetry' }])
/** Arrow keys / Home / End move between the section tabs (selecting as they go), as in the ARIA tabs pattern. */
function onTabKey(e: KeyboardEvent) {
  const ids = sections.value.map((s) => s.id)
  const i = ids.indexOf(section.value)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1
    : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (i + 1) % ids.length
    : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (i - 1 + ids.length) % ids.length : -1
  if (next < 0) return
  e.preventDefault()
  section.value = ids[next]
  void nextTick(() => document.getElementById(`settings-tab-${ids[next]}`)?.focus())
}
const title = computed(() => props.project ? t('settings.project.title', { project: props.project.name }) : t('settings.title'))

const aiFields = computed<{ key: keyof AiChoice; label: string; aria: string; choices: readonly string[] }[]>(() => [
  { key: 'model', label: t('settings.ai.model'), aria: t('settings.ai.modelAria'), choices: MODEL_CHOICES },
  { key: 'effort', label: t('settings.ai.effort'), aria: t('settings.ai.effortAria'), choices: EFFORT_CHOICES },
])
const optionLabel = (key: keyof AiChoice, v: string) => v === '' ? (key === 'model' ? defaultModelLabel() : defaultEffortLabel()) : v
const aiOverridden = (key: keyof AiChoice) => props.project?.ai?.[key] !== undefined
function setAiOverride(key: keyof AiChoice, on: boolean) {
  const p = props.project
  if (!p) return
  if (on) p.ai = { ...p.ai, [key]: aiDefaults.value[key] }
  else if (p.ai) { delete p.ai[key]; if (!Object.keys(p.ai).length) p.ai = undefined }
}
function setAiValue(key: keyof AiChoice, v: string) {
  if (props.project) props.project.ai = { ...props.project.ai, [key]: v }
}

// The built-in upload prompt is sent to the agent, so they stay in English and are not translated.
const entries = computed<{ key: PromptKey; label: string; multiline: boolean; hint: string; placeholder: string }[]>(() => [
  { key: 'upload', label: t('settings.prompt.upload'), multiline: false, hint: t('settings.prompt.upload.hint'), placeholder: DEFAULT_UPLOAD_PROMPT },
  { key: 'instructions', label: t('settings.prompt.instructions'), multiline: true, hint: t('settings.prompt.instructions.hint'), placeholder: t('settings.prompt.instructions.placeholder') },
])

// The Engage pane's instructions and starters, for every project (there are no per-project versions). They are sent to the agent, so the built-in texts are English.
const engageEntries = computed(() => [
  { key: ENGAGE_INSTRUCTIONS_KEY, label: t('settings.engage.instructions'), hint: t('settings.engage.instructions.hint'), placeholder: ENGAGE_INSTRUCTIONS, rows: 10 },
  ...ENGAGE_STARTERS.map((s) => ({ key: s.id, label: s.label, hint: s.hint, placeholder: s.prompt, rows: 6 })),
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

function setRunCommandText(text: string) {
  if (props.project) setRunCommand(props.project, text)
}
function setDevCommandText(text: string) {
  const p = props.project
  if (!p) return
  if (text.trim()) setDevCommand(p, text)
  else p.devCommand = undefined
}

const toolOverridden = computed(() => props.project?.tools?.terminalCommand !== undefined)
function setToolOverride(on: boolean) {
  const p = props.project
  if (!p) return
  p.tools = on ? { ...p.tools, terminalCommand: tools.value.terminalCommand } : undefined
}
function setToolText(text: string) {
  if (props.project) props.project.tools = { ...props.project.tools, terminalCommand: text }
}

// How often the remote is fetched: a whole number of minutes, 0 = never. Anything else is refused and the field goes back to the setting.
function minutesFrom(e: Event, current: number): number | undefined {
  const el = e.target as HTMLInputElement
  const m = el.value.trim() === '' ? undefined : validMinutes(Number(el.value))
  if (m === undefined) el.value = String(current)
  return m
}
const setAutoFetchAll = (e: Event) => { const m = minutesFrom(e, autoFetchMinutes.value); if (m !== undefined) autoFetchMinutes.value = m }
const fetchOverridden = computed(() => props.project?.autoFetchMinutes !== undefined)
function setFetchOverride(on: boolean) {
  if (props.project) props.project.autoFetchMinutes = on ? autoFetchMinutes.value : undefined
}
function setAutoFetchProject(e: Event) {
  const m = minutesFrom(e, props.project?.autoFetchMinutes ?? autoFetchMinutes.value)
  if (props.project && m !== undefined) props.project.autoFetchMinutes = m
}

const section = ref('interface')
// Each dialog starts on its first tab.
watch(() => [props.open, props.project?.id], () => { section.value = sections.value.some((s) => s.id === props.section) ? props.section! : sections.value[0].id })

watch(() => props.open, (open) => {
  if (open) dialog.value?.showModal()
  else if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="settings-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <h2 id="settings-title">{{ title }}</h2>
      <div class="body">
        <div class="tabs" role="tablist" aria-orientation="vertical" :aria-label="t('settings.sections')" @keydown="onTabKey">
          <button
            v-for="s in sections" :key="s.id" role="tab" class="tab" :id="`settings-tab-${s.id}`"
            :aria-selected="section === s.id" :aria-controls="'settings-panel'" :tabindex="section === s.id ? 0 : -1" :class="{ active: section === s.id }"
            @click="section = s.id"
          >{{ t(s.label) }}</button>
        </div>
        <div class="panel" role="tabpanel" id="settings-panel" :aria-labelledby="`settings-tab-${section}`">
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
          <fieldset v-if="section === 'interface'">
            <legend>{{ t('settings.sound') }}</legend>
            <label><input v-model="soundOnFinish" type="checkbox" data-testid="sound-on-finish"> {{ t('settings.sound.label') }}</label>
            <p class="hint">{{ t('settings.sound.hint') }}</p>
          </fieldset>
          <fieldset v-if="section === 'interface'">
            <legend>{{ t('shortcuts.title') }}</legend>
            <button type="button" @click="emit('shortcuts')">{{ t('shortcuts.open') }}</button>
          </fieldset>
          <fieldset v-if="section === 'git'">
            <legend>{{ t('settings.git.target') }}</legend>
            <label v-if="project" class="stack">
              <span class="hint">{{ t('settings.git.target.hint') }}</span>
              <input
                :aria-label="t('settings.git.target')" type="text" spellcheck="false" :placeholder="DEFAULT_GIT_TARGET"
                :value="project.gitTarget ?? ''" @input="project.gitTarget = ($event.target as HTMLInputElement).value || undefined; gitTargetChanged(project)"
              >
            </label>
            <p v-if="project" class="hint">{{ t('settings.git.project', { project: project.name }) }}</p>
          </fieldset>
          <fieldset v-if="section === 'git'">
            <legend>{{ t('settings.git.autoFetch') }}</legend>
            <span class="hint">{{ t('settings.git.autoFetch.hint') }}</span>
            <label v-if="!project" class="stack">
              <span>{{ t('settings.allProjects') }}</span>
              <input
                :aria-label="t('settings.allProjectsAria', { label: t('settings.git.autoFetch') })" data-testid="auto-fetch-all" type="number" min="0" step="1"
                :value="autoFetchMinutes" :placeholder="String(DEFAULT_AUTO_FETCH_MINUTES)" @change="setAutoFetchAll"
              >
            </label>
            <template v-if="project">
              <label>
                <input type="checkbox" :aria-label="t('settings.overrideAria', { label: t('settings.git.autoFetch') })" :checked="fetchOverridden" @change="setFetchOverride(($event.target as HTMLInputElement).checked)">
                {{ t('settings.override', { project: project.name }) }}
              </label>
              <input
                :aria-label="t('settings.thisProjectAria', { label: t('settings.git.autoFetch') })" data-testid="auto-fetch-project" type="number" min="0" step="1" :disabled="!fetchOverridden"
                :value="project.autoFetchMinutes ?? autoFetchMinutes" @change="setAutoFetchProject"
              >
            </template>
          </fieldset>
          <fieldset v-if="section === 'tools' && project">
            <legend>{{ t('settings.tools.devServer') }}</legend>
            <label class="stack">
              <span class="hint">{{ t('settings.tools.devServer.hint') }}</span>
              <input
                :aria-label="t('settings.tools.devServer')" type="text" spellcheck="false" placeholder="npm run dev"
                :value="project.devCommand ?? ''" @change="setDevCommandText(($event.target as HTMLInputElement).value)"
              >
            </label>
          </fieldset>
          <fieldset v-if="section === 'tools' && project">
            <legend>{{ t('settings.tools.runCommand') }}</legend>
            <label class="stack">
              <span class="hint">{{ t('settings.tools.runCommand.hint') }}</span>
              <input
                :aria-label="t('settings.tools.runCommand')" data-testid="run-command-setting" type="text" spellcheck="false" placeholder="./gradlew run"
                :value="project.runCommand ?? ''" @change="setRunCommandText(($event.target as HTMLInputElement).value)"
              >
            </label>
          </fieldset>
          <template v-if="section === 'ai'">
            <fieldset>
              <legend>{{ t('settings.ai.agent') }}</legend>
              <select v-if="!project" v-model="defaultHarness" :aria-label="t('settings.ai.agentAriaAll')" data-testid="harness-select-all">
                <option v-for="h in HARNESS_IDS" :key="h" :value="h">{{ harnessLabel(h) }}</option>
              </select>
              <template v-else>
                <label>
                  <input type="checkbox" :aria-label="t('settings.overrideAria', { label: t('settings.ai.agent') })" :checked="project.harness !== undefined" @change="project.harness = ($event.target as HTMLInputElement).checked ? defaultHarness : undefined">
                  {{ t('settings.override', { project: project.name }) }}
                </label>
                <select :aria-label="t('settings.ai.agentAria')" data-testid="harness-select" :disabled="project.harness === undefined" :value="harnessFor(project)" @change="project.harness = ($event.target as HTMLSelectElement).value as HarnessId">
                  <option v-for="h in HARNESS_IDS" :key="h" :value="h">{{ harnessLabel(h) }}</option>
                </select>
              </template>
              <p class="hint">{{ t('settings.ai.agentHint') }}</p>
            </fieldset>
            <p class="hint">{{ t('settings.ai.hint') }}</p>
            <fieldset v-for="f in aiFields" :key="f.key">
              <legend>{{ f.label }}</legend>
              <select v-if="!project" v-model="aiDefaults[f.key]" :aria-label="f.aria">
                <option v-for="c in ['', ...f.choices]" :key="c" :value="c">{{ optionLabel(f.key, c) }}</option>
              </select>
              <template v-else>
                <label>
                  <input type="checkbox" :aria-label="t('settings.ai.override', { label: f.label })" :checked="aiOverridden(f.key)" @change="setAiOverride(f.key, ($event.target as HTMLInputElement).checked)">
                  {{ t('settings.override', { project: project.name }) }}
                </label>
                <select :aria-label="`${f.label} for this project`" :disabled="!aiOverridden(f.key)" :value="aiOverridden(f.key) ? project.ai?.[f.key] : aiDefaults[f.key]" @change="setAiValue(f.key, ($event.target as HTMLSelectElement).value)">
                  <option v-for="c in ['', ...f.choices]" :key="c" :value="c">{{ optionLabel(f.key, c) }}</option>
                </select>
              </template>
            </fieldset>
          </template>
          <fieldset v-if="section === 'tools'">
            <legend>{{ t('settings.tools.terminal') }}</legend>
            <label v-if="!project" class="stack">
              <span>{{ t('settings.allProjects') }} <span class="hint">— {{ t('settings.tools.terminal.hint') }}</span></span>
              <input v-model="tools.terminalCommand" :aria-label="t('settings.allProjectsAria', { label: t('settings.tools.terminal') })" type="text" spellcheck="false">
            </label>
            <template v-if="project">
              <label>
                <input type="checkbox" :aria-label="t('settings.overrideAria', { label: t('settings.tools.terminal') })" :checked="toolOverridden" @change="setToolOverride(($event.target as HTMLInputElement).checked)">
                {{ t('settings.override', { project: project.name }) }}
              </label>
              <input
                :aria-label="t('settings.thisProjectAria', { label: t('settings.tools.terminal') })" type="text" spellcheck="false" :disabled="!toolOverridden"
                :value="project.tools?.terminalCommand ?? ''" :placeholder="tools.terminalCommand" @input="setToolText(($event.target as HTMLInputElement).value)"
              >
            </template>
          </fieldset>
          <template v-if="section === 'telemetry'">
            <fieldset data-testid="telemetry-panel">
              <legend>{{ t('settings.telemetry.title') }}</legend>
              <p class="hint">{{ t('settings.telemetry.intro') }}</p>
              <h3>{{ t('settings.telemetry.sent') }}</h3>
              <ul>
                <li>{{ t('settings.telemetry.sent.counts') }}</li>
                <li>{{ t('settings.telemetry.sent.perTask') }}</li>
                <li>{{ t('settings.telemetry.sent.sessions') }}</li>
                <li>{{ t('settings.telemetry.sent.app') }}</li>
              </ul>
              <h3>{{ t('settings.telemetry.never') }}</h3>
              <p class="hint">{{ t('settings.telemetry.never.text') }}</p>
              <p class="hint">{{ t('settings.telemetry.local') }}</p>
              <div class="telemetry-choice">
                <span data-testid="telemetry-status" role="status">{{ telemetryEnabled ? t('settings.telemetry.on') : t('settings.telemetry.off') }}</span>
                <button type="button" data-testid="telemetry-toggle" @click="telemetryEnabled = !telemetryEnabled">{{ telemetryEnabled ? t('settings.telemetry.optOut') : t('settings.telemetry.optIn') }}</button>
              </div>
            </fieldset>
          </template>
          <template v-if="section === 'engage'">
            <p class="hint">{{ t('settings.engage.hint') }}</p>
            <fieldset v-for="e in engageEntries" :key="e.key">
              <legend>{{ e.label }}</legend>
              <label class="stack">
                <span class="hint">{{ e.hint }}</span>
                <textarea v-model="engagePrompts[e.key]" :aria-label="t('settings.engage.aria', { label: e.label })" :rows="e.rows" spellcheck="true" :placeholder="e.placeholder" />
              </label>
            </fieldset>
          </template>
          <template v-if="section === 'prompts'">
            <fieldset v-for="e in entries" :key="e.key">
              <legend>{{ e.label }}</legend>
              <label v-if="!project" class="stack">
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
            </fieldset>
          </template>
        </div>
      </div>
      <div class="buttons">
        <p class="footer-note hint" data-testid="settings-footer">{{ project ? t('settings.footer.project') : t('settings.footer.global') }}</p>
        <button autofocus @click="emit('close')">{{ t('common.close') }}</button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 80vw; height: 80vh; max-width: none; max-height: none; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { box-sizing: border-box; height: 100%; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
h2 { margin: 0; font-size: 1.154rem; }
.body { display: flex; gap: 16px; flex: 1; min-height: 0; }
.tabs { flex: none; width: 130px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--border); padding-right: 10px; }
.tab { text-align: left; border: 0; background: transparent; }
.tab:hover { background: var(--bg-hover); }
.tab.active { background: var(--bg-selected); }
.panel { flex: 1; display: flex; flex-direction: column; gap: 14px; overflow: auto; }
fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
legend { padding: 0; margin-bottom: 8px; font-weight: 600; }
h3 { margin: 8px 0 0; font-size: 1rem; }
ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; }
.telemetry-choice { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.stack { flex-direction: column; align-items: stretch; cursor: default; }
.hint { margin: 0; color: var(--fg-dim); }
input:disabled, textarea:disabled, select:disabled { opacity: 0.5; cursor: not-allowed; }
input[type='text'], textarea, select { resize: vertical; font: inherit; padding: 5px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.buttons { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.footer-note { font-size: 0.923rem; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
