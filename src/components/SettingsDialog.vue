<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { DEFAULT_VERIFICATION } from '../../electron/prompts'
import { DEFAULT_REVIEW_PROMPT } from '../model/taskTypes'
import ResettablePrompt from './ResettablePrompt.vue'
import { aiOverrideFor, defaultAiFor, setAiOverride, setDefaultAi, defaultHarness, fastInstall, harnessFor, autoFetchMinutes, DEFAULT_AUTO_FETCH_MINUTES, DEFAULT_GIT_TARGET, DEFAULT_UPLOAD_PROMPT, defaultEffortLabel, defaultModelLabel, prompts, reviewPrompt, engagePrompts, ENGAGE_INSTRUCTIONS_KEY, soundOnFinish, theme, tools, validMinutes, verification, type AiChoice, type PromptKey } from '../model/settings'
import { platform } from '../platform'
import { agentModels, effortChoices, loadAgentModels, modelChoices } from '../model/agentModels'
import { LOCALES, locale, t, type MessageKey } from '../i18n'
import { HARNESS_IDS, harnessLabel } from '../model/harness'
import { ENGAGE_INSTRUCTIONS, ENGAGE_STARTERS } from '../model/engage'
import { changeProjectOrigin, gitTargetChanged, maintainPools, projects, setDevCommand, setRunCommand, setUpstreamUrl } from '../model/store'
import { telemetryEnabled } from '../model/telemetry'
import { snapshotSettings, type SettingsSnapshot } from '../model/settingsSnapshot'
import { isValidGitUrl } from '../model/git'
import { DONE_CHOICES } from '../model/finish'
import type { HarnessId } from '../../electron/agentEvents'
import { MAX_POOL_SIZE, type DoneWhen, type Project } from '../model/types'

const props = defineProps<{ open: boolean; project?: Project; /** The tab to open on; the first when absent. */ section?: string }>()
const emit = defineEmits<{ close: []; shortcuts: [] }>()
const dialog = ref<HTMLDialogElement>()

// Without a project this is the global dialog (the cog at the bottom left); with one it holds that project's overrides.
const sections = computed<{ id: string; label: MessageKey }[]>(() => props.project
  ? [{ id: 'git', label: 'settings.tab.git' }, { id: 'remotes', label: 'settings.tab.remotes' }, { id: 'ai', label: 'settings.tab.ai' }, { id: 'prompts', label: 'settings.tab.prompts' }, { id: 'tools', label: 'settings.tab.tools' }]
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

// Each agent has its own model and effort; the tab shows one agent's, starting with the one new tasks would use.
const aiAgent = ref<HarnessId>('claude')
watch(() => [props.open, props.project?.id, harnessFor(props.project)] as const, () => { aiAgent.value = harnessFor(props.project) }, { immediate: true })

/** What the dropdown for a field shows: the project's override if it has one, else the central default. */
const aiValue = (key: keyof AiChoice) => aiOverrideFor(props.project, aiAgent.value)[key] ?? defaultAiFor(aiAgent.value)[key]
const aiFields = computed(() => ([
  { key: 'model', label: t('settings.ai.model'), aria: t('settings.ai.modelAria'), choices: modelChoices(aiAgent.value, aiValue('model')) },
  { key: 'effort', label: t('settings.ai.effort'), aria: t('settings.ai.effortAria'), choices: effortChoices(aiAgent.value, aiValue('model'), aiValue('effort')) },
] as const).filter((f) => f.choices.length))
const optionLabel = (key: keyof AiChoice, v: string) => v === '' ? (key === 'model' ? defaultModelLabel(aiAgent.value) : defaultEffortLabel(aiAgent.value)) : v
const aiOverridden = (key: keyof AiChoice) => aiOverrideFor(props.project, aiAgent.value)[key] !== undefined
function setAiOverridden(key: keyof AiChoice, on: boolean) {
  if (props.project) setAiOverride(props.project, aiAgent.value, key, on ? defaultAiFor(aiAgent.value)[key] : undefined)
}
function setAiValue(key: keyof AiChoice, v: string) {
  if (props.project) setAiOverride(props.project, aiAgent.value, key, v)
  else setDefaultAi(aiAgent.value, key, v)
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

// The contribute command's two ready-made choices (what the new-project wizard offers), copied into this project's own Upload prompt.
const PUSH_PRESET = 'Commit and push to origin main, rebasing if necessary'
const PR_PRESET = 'Commit to an appropriately-named new branch on origin and open a PR to upstream'
function usePreset(text: string) {
  if (props.project) props.project.prompts = { ...props.project.prompts, upload: text }
}

// Done when: stored only when it is not the default (CI passing).
const doneWhen = computed(() => props.project?.doneWhen ?? 'ci')
function setDoneWhen(v: DoneWhen) {
  if (props.project) props.project.doneWhen = v === 'ci' ? undefined : v
}

// Git remotes. The upstream is saved as soon as it is valid; the origin only after the new repository has been checked against the old.
const originDraft = ref('')
const upstreamDraft = ref('')
const originBusy = ref(false)
const originMessage = ref<{ kind: 'ok' | 'error'; text: string }>()
function resetRemoteDrafts() {
  originDraft.value = props.project?.gitUrl ?? ''
  upstreamDraft.value = props.project?.upstreamUrl ?? ''
  originMessage.value = undefined
}
watch(() => [props.open, props.project?.id], resetRemoteDrafts, { immediate: true })
const originTrimmed = computed(() => originDraft.value.trim())
const originError = computed(() => {
  if (!originTrimmed.value || originTrimmed.value === props.project?.gitUrl) return ''
  if (!isValidGitUrl(originTrimmed.value)) return t('project.err.url')
  if (projects.value.some((p) => p.id !== props.project?.id && p.gitUrl === originTrimmed.value)) return t('project.err.dup')
  return ''
})
const originChanged = computed(() => !!originTrimmed.value && originTrimmed.value !== props.project?.gitUrl)
const upstreamError = computed(() => (upstreamDraft.value.trim() && !isValidGitUrl(upstreamDraft.value.trim()) ? t('project.err.upstream') : ''))
function saveUpstream() {
  if (!props.project || upstreamError.value) return
  setUpstreamUrl(props.project.id, upstreamDraft.value)
}
async function saveOrigin() {
  if (!originChanged.value || originError.value) return
  await changeOrigin(originTrimmed.value)
}
async function changeOrigin(url: string) {
  const p = props.project
  if (!p || originBusy.value) return
  originBusy.value = true
  originMessage.value = undefined
  try {
    const r = await changeProjectOrigin(p.id, url)
    if (r.ok) originMessage.value = { kind: 'ok', text: t('settings.remotes.changed') }
    else {
      originMessage.value = { kind: 'error', text: t(r.reason === 'unrelated' ? 'settings.remotes.unrelated' : 'settings.remotes.unverifiable') }
      originDraft.value = p.gitUrl
    }
  } catch (e: any) {
    originMessage.value = { kind: 'error', text: t('settings.remotes.unreachable', { message: String(e?.message ?? e) }) }
  } finally {
    originBusy.value = false
  }
}

// Revert: back to how things were when the dialog opened.
const snapshot = shallowRef<SettingsSnapshot>()
watch(() => [props.open, props.project?.id], () => { snapshot.value = props.open ? snapshotSettings(props.project) : undefined }, { immediate: true })
const changed = computed(() => snapshot.value?.changed() ?? false)
async function revert() {
  const before = snapshot.value
  if (!before) return
  before.revert()
  resetRemoteDrafts()
  if (before.gitUrl && props.project && props.project.gitUrl !== before.gitUrl) {
    // Going back to the old origin is checked like any other change of origin; if that fails, show why.
    section.value = 'remotes'
    originDraft.value = before.gitUrl
    await changeOrigin(before.gitUrl)
  }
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

const fastInstallOverridden = computed(() => props.project?.fastInstall !== undefined)
function setFastInstallOverride(on: boolean) {
  if (props.project) props.project.fastInstall = on ? fastInstall.value : undefined
}

function setPoolSize(e: Event) {
  const el = e.target as HTMLInputElement
  const n = Number(el.value)
  if (!props.project || el.value.trim() === '' || !Number.isInteger(n) || n < 0 || n > MAX_POOL_SIZE) { el.value = String(props.project?.poolSize ?? 0); return }
  props.project.poolSize = n || undefined
  maintainPools(props.project)
}

const section = ref('interface')
// Each dialog starts on its first tab.
watch(() => [props.open, props.project?.id], () => { section.value = sections.value.some((s) => s.id === props.section) ? props.section! : sections.value[0].id })

// Asked afresh each time the tab is opened, since signing in or updating an agent changes what it offers.
watch(() => (props.open && section.value === 'ai' ? aiAgent.value : undefined), (h) => { if (h) void loadAgentModels(h, true) })

// 0.0.0 is the package.json placeholder, so it means an unpackaged build.
const appVersion = ref('')
watch(() => props.open, (open) => {
  if (open && !props.project && !appVersion.value) platform.getAppInfo().then((i) => { appVersion.value = i?.version === '0.0.0' ? 'dev' : i?.version ?? '' }).catch(() => {})
  if (open) dialog.value?.showModal()
  else if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="settings-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <div class="head">
        <h2 id="settings-title">{{ title }}</h2>
        <span v-if="!project && appVersion" class="version" data-testid="app-version">{{ appVersion }}</span>
      </div>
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
            <label><input v-model="theme" type="radio" name="theme" value="vdu"> {{ t('settings.vdu') }}</label>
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
          <fieldset v-if="section === 'git' && project">
            <legend>{{ t('project.trust') }}</legend>
            <span class="hint">{{ t('project.trust.help') }}</span>
            <label>
              <input type="checkbox" data-testid="trust-project" :checked="project.trusted === true" @change="project.trusted = ($event.target as HTMLInputElement).checked || undefined">
              {{ t('project.trust') }}
            </label>
          </fieldset>
          <fieldset v-if="section === 'git' && project">
            <legend>{{ t('settings.pool') }}</legend>
            <span class="hint">{{ t('settings.pool.hint') }}</span>
            <input
              :aria-label="t('settings.pool')" data-testid="pool-size" type="number" min="0" :max="MAX_POOL_SIZE" step="1"
              :value="project.poolSize ?? 0" @change="setPoolSize"
            >
          </fieldset>
          <fieldset v-if="section === 'git' && project">
            <legend>{{ t('project.doneWhen') }}</legend>
            <span class="hint">{{ t('project.doneWhen.help') }}</span>
            <label v-for="d in DONE_CHOICES" :key="d.id" :title="t(`done.${d.id}.help` as MessageKey)">
              <input type="radio" name="done-when" :value="d.id" :checked="doneWhen === d.id" @change="setDoneWhen(d.id)">
              {{ t(`done.${d.id}.label` as MessageKey) }}
            </label>
          </fieldset>
          <template v-if="section === 'remotes' && project">
            <fieldset>
              <legend>{{ t('project.origin') }}</legend>
              <span class="hint">{{ t('project.origin.help') }}</span>
              <input v-model="originDraft" :aria-label="t('project.origin')" data-testid="origin-url" type="text" spellcheck="false" autocomplete="off" placeholder="https://github.com/owner/repo.git" :disabled="originBusy" @keydown.enter.prevent="saveOrigin">
              <span v-if="originError" class="error">{{ originError }}</span>
              <span class="hint">{{ t('settings.remotes.origin.hint') }}</span>
              <div class="row">
                <button type="button" data-testid="origin-change" :disabled="!originChanged || !!originError || originBusy" @click="saveOrigin">{{ originBusy ? t('settings.remotes.checking') : t('settings.remotes.change') }}</button>
                <span v-if="originMessage" :class="originMessage.kind === 'error' ? 'error' : 'hint'" :role="originMessage.kind === 'error' ? 'alert' : 'status'" data-testid="origin-message">{{ originMessage.text }}</span>
              </div>
            </fieldset>
            <fieldset>
              <legend>{{ t('project.upstream') }} <span class="hint">{{ t('common.optional') }}</span></legend>
              <span class="hint">{{ t('project.upstream.help') }}</span>
              <input v-model="upstreamDraft" :aria-label="t('project.upstream')" data-testid="upstream-url" type="text" spellcheck="false" autocomplete="off" :placeholder="t('project.upstream.placeholder')" @change="saveUpstream">
              <span v-if="upstreamError" class="error">{{ upstreamError }}</span>
            </fieldset>
          </template>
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
            <fieldset>
              <legend>{{ t('settings.ai.for') }}</legend>
              <select v-model="aiAgent" :aria-label="t('settings.ai.for')" data-testid="ai-agent">
                <option v-for="h in HARNESS_IDS" :key="h" :value="h">{{ harnessLabel(h) }}</option>
              </select>
            </fieldset>
            <p v-if="aiAgent !== 'claude' && !agentModels[aiAgent]" class="hint" role="status">{{ t('settings.ai.loading', { agent: harnessLabel(aiAgent) }) }}</p>
            <p v-else-if="aiAgent !== 'claude' && !agentModels[aiAgent]?.length" class="hint" data-testid="ai-no-models">{{ t('settings.ai.none', { agent: harnessLabel(aiAgent) }) }}</p>
            <fieldset v-for="f in aiFields" :key="f.key">
              <legend>{{ f.label }}</legend>
              <select v-if="!project" :value="aiValue(f.key)" :aria-label="f.aria" @change="setAiValue(f.key, ($event.target as HTMLSelectElement).value)">
                <option v-for="c in ['', ...f.choices]" :key="c" :value="c">{{ optionLabel(f.key, c) }}</option>
              </select>
              <template v-else>
                <label>
                  <input type="checkbox" :aria-label="t('settings.ai.override', { label: f.label })" :checked="aiOverridden(f.key)" @change="setAiOverridden(f.key, ($event.target as HTMLInputElement).checked)">
                  {{ t('settings.override', { project: project.name }) }}
                </label>
                <select :aria-label="`${f.label} for this project`" :disabled="!aiOverridden(f.key)" :value="aiValue(f.key)" @change="setAiValue(f.key, ($event.target as HTMLSelectElement).value)">
                  <option v-for="c in ['', ...f.choices]" :key="c" :value="c">{{ optionLabel(f.key, c) }}</option>
                </select>
              </template>
            </fieldset>
          </template>
          <fieldset v-if="section === 'tools'" :title="t('settings.tools.fastInstall.hint')">
            <legend>{{ t('settings.tools.fastInstall') }}</legend>
            <label v-if="!project">
              <input v-model="fastInstall" type="checkbox" data-testid="fast-install-all" :aria-label="t('settings.allProjectsAria', { label: t('settings.tools.fastInstall') })">
              {{ t('settings.allProjects') }}
            </label>
            <template v-else>
              <label>
                <input type="checkbox" :aria-label="t('settings.overrideAria', { label: t('settings.tools.fastInstall') })" data-testid="fast-install-override" :checked="fastInstallOverridden" @change="setFastInstallOverride(($event.target as HTMLInputElement).checked)">
                {{ t('settings.override', { project: project.name }) }}
              </label>
              <label>
                <input
                  type="checkbox" :aria-label="t('settings.thisProjectAria', { label: t('settings.tools.fastInstall') })" data-testid="fast-install-project"
                  :disabled="!fastInstallOverridden" :checked="project.fastInstall ?? fastInstall" @change="project.fastInstall = ($event.target as HTMLInputElement).checked"
                >
                {{ t('settings.tools.fastInstall') }}
              </label>
            </template>
          </fieldset>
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
                <ResettablePrompt v-model="engagePrompts[e.key]" :default-text="e.placeholder" :label="t('settings.engage.aria', { label: e.label })" :rows="e.rows" :testid="`engage-${e.key}`" />
              </label>
            </fieldset>
          </template>
          <template v-if="section === 'prompts'">
            <template v-for="e in entries" :key="e.key">
            <fieldset>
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
                <div v-if="e.key === 'upload'" class="row">
                  <button type="button" @click="usePreset(PUSH_PRESET)">{{ t('settings.prompt.upload.preset.push') }}</button>
                  <button type="button" @click="usePreset(PR_PRESET)">{{ t('settings.prompt.upload.preset.pr') }}</button>
                </div>
              </template>
            </fieldset>
            <fieldset v-if="e.key === 'upload' && !project">
              <legend>{{ t('settings.verification') }}</legend>
              <label><input v-model="verification.enabled" type="checkbox" data-testid="verification-enabled"> {{ t('settings.verification.label') }}</label>
              <p class="hint">{{ t('settings.verification.hint') }}</p>
              <ResettablePrompt v-model="verification.text" :default-text="DEFAULT_VERIFICATION" :label="t('settings.verification.textAria')" :disabled="!verification.enabled" testid="verification" />
            </fieldset>
            </template>
            <fieldset v-if="!project">
              <legend>{{ t('settings.review') }}</legend>
              <p class="hint">{{ t('settings.review.hint') }}</p>
              <ResettablePrompt v-model="reviewPrompt.text" :default-text="DEFAULT_REVIEW_PROMPT" :label="t('settings.review.textAria')" :rows="14" testid="review" />
            </fieldset>
          </template>
        </div>
      </div>
      <div class="buttons">
        <p class="footer-note hint" data-testid="settings-footer">{{ project ? t('settings.footer.project') : t('settings.footer.global') }}</p>
        <div class="actions">
          <button type="button" data-testid="settings-revert" :disabled="!changed || originBusy" @click="revert">{{ t('settings.revert') }}</button>
          <button autofocus @click="emit('close')">{{ t('common.close') }}</button>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 80vw; height: 80vh; max-width: none; max-height: none; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { box-sizing: border-box; height: 100%; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
.head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.version { color: var(--fg-dim); font-size: .85rem; }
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
.actions { display: flex; gap: 8px; margin-left: auto; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.error { color: var(--c-error); font-size: 0.923rem; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.footer-note { font-size: 0.923rem; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
