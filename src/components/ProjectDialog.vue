<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { isValidGitUrl } from '../model/git'
import { t, type MessageKey } from '../i18n'
import { discardProbe, findForkParent, probeProject } from '../model/store'
import { DEFAULT_UPLOAD_PROMPT } from '../model/settings'
import { DONE_CHOICES } from '../model/finish'
import { isValidTarget, suggestSetup } from '../model/workflow'
import type { DoneWhen } from '../model/types'
import type { ProjectDetection } from '../platform'

const props = defineProps<{
  open: boolean
  /** Present when editing an existing project. */
  editing?: { gitUrl: string; upstreamUrl?: string; devCommand?: string; contributeCommand?: string; doneWhen?: DoneWhen }
  /** Origin URLs already used by other projects. */
  existingUrls: string[]
}>()
const emit = defineEmits<{ save: [gitUrl: string, upstreamUrl: string | undefined, devCommand: string, contributeCommand: string, doneWhen: DoneWhen, gitTarget: string, runCommand: string]; cancel: [] }>()

const PUSH_DEFAULT = 'Commit and push to origin main, rebasing if necessary'
const PR_DEFAULT = 'Commit to an appropriately-named new branch on origin and open a PR to upstream'
type Choice = 'push' | 'pr' | 'other'

const dialog = ref<HTMLDialogElement>()
const originInput = ref<HTMLInputElement>()
const step = ref<1 | 2>(1)
const origin = ref('')
const upstream = ref('')
const devCommand = ref('')
const runCommand = ref('')
const cloning = ref(false)
const cloneError = ref('')
const detection = ref<ProjectDetection>()
/** The origin URL `detection` was made for, so going back and forward again does not clone twice. */
let probedUrl = ''
/** True if the wizard's clone created the planet for `probedUrl`, so cancelling should delete it again. */
let planetCreated = false

const doneWhen = ref<DoneWhen>('ci')
const gitTarget = ref('')
/** Why the setup step's choices were pre-selected, from the repository's history. */
const reasons = ref<string[]>([])
/** Set once the user changes any setup choice, after which the history never overrides it. */
let setupTouched = false
const choice = ref<Choice>('push')
const texts = ref<Record<Choice, string>>({ push: PUSH_DEFAULT, pr: PR_DEFAULT, other: '' })
const otherInput = ref<HTMLInputElement>()

const o = computed(() => origin.value.trim())
const u = computed(() => upstream.value.trim())
const originError = computed(() => {
  if (!o.value) return ''
  if (!isValidGitUrl(o.value)) return t('project.err.url')
  if (props.existingUrls.includes(o.value)) return t('project.err.dup')
  return ''
})
const upstreamError = computed(() => (u.value && !isValidGitUrl(u.value) ? t('project.err.upstream') : ''))
/** Set once the user types in the upstream field: from then on it is never filled in automatically. */
let upstreamEdited = false
let forkLookup = 0
let upstreamAutoFilled = ''
watch(o, async (url) => {
  const mine = ++forkLookup
  if (props.editing || upstreamEdited || !url || originError.value) return
  const parent = await findForkParent(url)
  if (mine !== forkLookup || upstreamEdited) return
  // Only a value we filled in ourselves is replaced, so a later non-fork origin clears a stale suggestion.
  upstreamAutoFilled = parent ?? ''
  upstream.value = upstreamAutoFilled
})
const urlsOk = computed(() => !!o.value && !originError.value && !upstreamError.value)
const contribute = computed(() => texts.value[choice.value].trim())
const targetError = computed(() => (isValidTarget(gitTarget.value) ? '' : t('project.target.error')))
const canAdd = computed(() => !!contribute.value && !targetError.value)

watch(() => props.open, async (open) => {
  if (open) {
    step.value = 1
    cloning.value = false
    cloneError.value = ''
    detection.value = undefined
    probedUrl = ''
    planetCreated = false
    origin.value = props.editing?.gitUrl ?? ''
    upstreamEdited = false
    upstreamAutoFilled = ''
    forkLookup++
    upstream.value = props.editing?.upstreamUrl ?? ''
    devCommand.value = props.editing?.devCommand ?? ''
    runCommand.value = ''
    doneWhen.value = props.editing?.doneWhen ?? 'ci'
    gitTarget.value = ''
    reasons.value = []
    setupTouched = false
    texts.value = { push: PUSH_DEFAULT, pr: PR_DEFAULT, other: '' }
    const saved = props.editing?.contributeCommand?.trim()
    if (!saved || saved === DEFAULT_UPLOAD_PROMPT || saved === PUSH_DEFAULT) choice.value = 'push'
    else if (saved === PR_DEFAULT) choice.value = 'pr'
    else { choice.value = 'other'; texts.value.other = saved }
    dialog.value?.showModal()
    await nextTick()
    originInput.value?.select()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

function pick(c: Choice) {
  setupTouched = true
  choice.value = c
}

/** Pre-selects the setup step's choices from the repository's history, unless the user has already made their own. */
function applySuggestion() {
  if (props.editing || setupTouched) return
  const s = suggestSetup(detection.value?.workflow, !!u.value)
  choice.value = s.contribute
  doneWhen.value = s.doneWhen
  gitTarget.value = s.target
  reasons.value = s.reasons
}

/** Editing a preset copies it into "Other" and edits it there, so the presets themselves stay as they are. */
async function editAsOther(c: 'push' | 'pr') {
  setupTouched = true
  texts.value.other = texts.value[c]
  choice.value = 'other'
  await nextTick()
  otherInput.value?.focus()
}

async function clone() {
  if (!urlsOk.value || cloning.value) return
  cloneError.value = ''
  if (probedUrl !== o.value) {
    await discardPlanetIfWeMadeIt() // the URL was changed after going back: the earlier clone is not needed
    cloning.value = true
    try {
      const r = await probeProject(o.value)
      detection.value = r
      probedUrl = o.value
      planetCreated = r.planetCreated
      devCommand.value = detection.value.devCommands[0] ?? ''
      runCommand.value = detection.value.runCommands?.[0] ?? ''
    } catch (e: any) {
      cloneError.value = String(e?.message ?? e)
      return
    } finally {
      cloning.value = false
    }
  }
  applySuggestion()
  step.value = 2
}

async function discardPlanetIfWeMadeIt() {
  const url = probedUrl
  const made = planetCreated
  probedUrl = ''
  planetCreated = false
  if (url && made) await discardProbe(url)
}

/** Every way out of the wizard except "Add project": the clone made in step 1 is removed again. */
function cancel() {
  void discardPlanetIfWeMadeIt()
  emit('cancel')
}

function submit() {
  if (props.editing) {
    if (urlsOk.value && canAdd.value) emit('save', o.value, u.value || undefined, devCommand.value.trim(), contribute.value, doneWhen.value, '', '')
  } else if (step.value === 1) void clone()
  else if (canAdd.value) emit('save', o.value, u.value || undefined, devCommand.value.trim(), contribute.value, doneWhen.value, gitTarget.value.trim(), runCommand.value.trim())
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="project-title" @cancel.prevent="cancel" @click.self="cancel">
    <form @submit.prevent="submit">
      <h2 id="project-title">{{ editing ? t('project.dlg.edit') : step === 1 ? t('project.dlg.step1') : t('project.dlg.step2') }}</h2>

      <template v-if="editing || step === 1">
        <label>
          {{ t('project.origin') }}
          <input ref="originInput" v-model="origin" type="text" spellcheck="false" autocomplete="off" placeholder="https://github.com/owner/repo.git" :disabled="cloning" />
          <span class="help">{{ t('project.origin.help') }}</span>
        </label>
        <p class="error">{{ originError }}</p>
        <label>
          {{ t('project.upstream') }} <span class="opt">{{ t('common.optional') }}</span>
          <input v-model="upstream" @input="upstreamEdited = true" type="text" spellcheck="false" autocomplete="off" :placeholder="t('project.upstream.placeholder')" :disabled="cloning" />
          <span class="help">{{ t('project.upstream.help') }}</span>
        </label>
        <p class="error">{{ upstreamError }}</p>
        <p v-if="cloning" class="help" role="status">{{ t('project.cloning') }}</p>
        <p v-if="cloneError" class="error" role="alert">{{ cloneError }}</p>
      </template>

      <template v-if="editing || step === 2">
        <p v-if="!editing && detection?.webApp" class="detected" data-testid="detected">{{ t('project.detected.web', { framework: detection.webApp.framework }) }}</p>
        <p v-else-if="!editing && detection?.runCommands?.length" class="detected" data-testid="detected">{{ t('project.detected.run') }}</p>
        <p v-else-if="!editing" class="detected" data-testid="detected">{{ t('project.detected.none') }}</p>
        <p v-if="!editing && reasons.length" class="detected" data-testid="suggested">{{ t('project.reasons', { reasons: reasons.join('; ') }) }}</p>
        <label v-if="!editing && detection?.webApp">
          {{ t('project.devCommand') }} <span class="opt">{{ t('common.optional') }}</span>
          <input v-model="devCommand" type="text" spellcheck="false" autocomplete="off" placeholder="npm run dev" />
          <span class="help">{{ t('project.devCommand.help') }}</span>
        </label>

        <label v-if="!editing && detection?.runCommands?.length">
          {{ t('project.runCommand') }} <span class="opt">{{ t('common.optional') }}</span>
          <input v-model="runCommand" type="text" spellcheck="false" autocomplete="off" placeholder="./gradlew run" data-testid="run-command-input" />
          <span v-if="detection.runCommands.length > 1" class="chips">
            <button v-for="c in detection.runCommands" :key="c" type="button" class="chip" @click="runCommand = c">{{ c }}</button>
          </span>
          <span class="help">{{ t('project.runCommand.help') }}</span>
        </label>

        <fieldset>
          <legend>{{ t('project.contribute') }}</legend>
          <span class="help">{{ t('project.contribute.help') }}</span>
          <div v-for="c in (['push', 'pr'] as const)" :key="c" class="opt-row">
            <label class="radio">
              <input type="radio" name="contribute" :checked="choice === c" @change="pick(c)" />
              <span>{{ texts[c] }}</span>
            </label>
            <button v-if="choice === c" type="button" class="small" @click="editAsOther(c)">{{ t('common.edit') }}</button>
          </div>
          <div class="opt-row">
            <label class="radio">
              <input type="radio" name="contribute" :checked="choice === 'other'" @change="pick('other')" />
              <span>{{ t('project.contribute.other') }}</span>
            </label>
          </div>
          <input v-if="choice === 'other'" ref="otherInput" v-model="texts.other" type="text" spellcheck="false" autocomplete="off" :placeholder="t('project.contribute.other.placeholder')" :aria-label="t('project.contribute.other.aria')" />
        </fieldset>

        <fieldset>
          <legend>{{ t('project.doneWhen') }}</legend>
          <span class="help">{{ t('project.doneWhen.help') }}</span>
          <label v-for="d in DONE_CHOICES" :key="d.id" class="radio" :title="t(`done.${d.id}.help` as MessageKey)">
            <input type="radio" name="done-when" :value="d.id" v-model="doneWhen" @change="setupTouched = true" />
            <span>{{ t(`done.${d.id}.label` as MessageKey) }}</span>
          </label>
        </fieldset>

        <template v-if="!editing">
          <label>
            {{ t('project.target') }} <span class="opt">{{ t('common.optional') }}</span>
            <input v-model="gitTarget" @input="setupTouched = true" type="text" spellcheck="false" autocomplete="off" :placeholder="detection?.workflow?.defaultBranch ? `origin/${detection.workflow.defaultBranch}` : t('project.target.placeholder')" />
            <span class="help">{{ t('project.target.help') }}</span>
          </label>
          <p class="error">{{ targetError }}</p>
        </template>
      </template>

      <p v-if="editing" class="help">{{ t('project.existingNote') }}</p>
      <div class="buttons">
        <span v-if="!editing" class="step">{{ t('project.dlg.step', { n: step }) }}</span>
        <button type="button" @click="cancel">{{ t('common.cancel') }}</button>
        <button v-if="!editing && step === 2" type="button" @click="step = 1">{{ t('project.back') }}</button>
        <button v-if="!editing && step === 1" type="submit" class="primary" :disabled="!urlsOk || cloning">{{ cloning ? t('project.cloningBtn') : t('project.clone') }}</button>
        <button v-else type="submit" class="primary" :disabled="!canAdd || (!!editing && !urlsOk)">{{ editing ? t('project.save') : t('project.add') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 600px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
form { padding: 16px 20px; display: flex; flex-direction: column; gap: 6px; }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
label { display: flex; flex-direction: column; gap: 6px; color: var(--fg); }
.opt, .help { color: var(--fg-dim); font-size: 0.923rem; }
p.help { margin: 0; }
input { font: inherit; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
input:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
.error { margin: 0; min-height: 1.2em; color: var(--c-error); font-size: 0.923rem; }
.buttons { display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 4px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.primary { background: var(--c-running); border-color: var(--c-running); color: var(--on-accent); }
fieldset { border: 1px solid var(--border); border-radius: 6px; margin: 4px 0 0; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
legend { padding: 0 4px; }
.buttons .step { margin-right: auto; }
.step, .detected { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
.detected { color: var(--fg); }
.opt-row { display: flex; align-items: center; gap: 8px; }
.radio { flex-direction: row; align-items: center; gap: 8px; flex: 1; }
.radio input { margin: 0; }
input.grow { flex: 1; }
button.small { padding: 1px 8px; font-size: 0.846rem; }
button:disabled { opacity: .5; cursor: default; }
</style>
