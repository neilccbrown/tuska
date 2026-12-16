<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { isValidGitUrl } from '../model/git'
import { t, type MessageKey } from '../i18n'
import { discardProbe, findForkParent, probeProject } from '../model/store'
import { canSignInToGitLab, openGitLabSignIn, signInHostIn } from '../model/gitlab'
import { DONE_CHOICES } from '../model/finish'
import { isValidTarget, suggestSetup } from '../model/workflow'
import type { DoneWhen } from '../model/types'
import { platform, type GitHubRepo, type ProjectDetection } from '../platform'

const props = defineProps<{
  open: boolean
  /** Origin URLs already used by other projects. */
  existingUrls: string[]
}>()
const emit = defineEmits<{ save: [gitUrl: string, upstreamUrl: string | undefined, devCommand: string, contributeCommand: string, doneWhen: DoneWhen, gitTarget: string, runCommand: string, trusted: boolean]; cancel: [] }>()

const PUSH_DEFAULT = 'Commit and push to origin main, rebasing if necessary'
const PR_DEFAULT = 'Commit to an appropriately-named new branch on origin and open a PR to upstream'
type Choice = 'push' | 'pr' | 'other'

const dialog = ref<HTMLDialogElement>()
const originInput = ref<HTMLInputElement>()
const runInput = ref<HTMLInputElement>()
const devInput = ref<HTMLInputElement>()
const step = ref<1 | 2 | 3>(1)
const origin = ref('')
const upstream = ref('')
const devCommand = ref('')
const runCommand = ref('')
const trusted = ref(true)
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
  if (upstreamEdited || !url || originError.value) return
  const parent = await findForkParent(url)
  if (mine !== forkLookup || upstreamEdited) return
  // Only a value we filled in ourselves is replaced, so a later non-fork origin clears a stale suggestion.
  upstreamAutoFilled = parent ?? ''
  upstream.value = upstreamAutoFilled
})
/** Set if an error from the wizard says GitLab needs a sign-in. The sign-in dialog opens over this one. */
const errorSignIn = computed(() => (canSignInToGitLab() ? signInHostIn(cloneError.value) : undefined))
const urlsOk = computed(() => !!o.value && !originError.value && !upstreamError.value)
const contribute = computed(() => texts.value[choice.value].trim())
const targetError = computed(() => (gitTarget.value.trim() && isValidTarget(gitTarget.value) ? '' : t('project.target.error')))
const canAdd = computed(() => !!contribute.value && !targetError.value)
/** The last step asks for a dev server command for a web project, and for a run command otherwise. */
const isWeb = computed(() => !!detection.value?.webApp)
const title = computed(() => (step.value === 3 && isWeb.value ? t('project.dlg.step3.web') : t(`project.dlg.step${step.value}`)))

watch(() => props.open, async (open) => {
  if (open) {
    step.value = 1
    cloning.value = false
    cloneError.value = ''
    detection.value = undefined
    probedUrl = ''
    planetCreated = false
    origin.value = ''
    upstreamEdited = false
    upstreamAutoFilled = ''
    forkLookup++
    upstream.value = ''
    devCommand.value = ''
    runCommand.value = ''
    trusted.value = true
    doneWhen.value = 'ci'
    gitTarget.value = ''
    reasons.value = []
    setupTouched = false
    texts.value = { push: PUSH_DEFAULT, pr: PR_DEFAULT, other: '' }
    choice.value = 'push'
    picking.value = false
    filter.value = ''
    ghRepos.value = undefined
    void platform.listGitHubRepos().then((r) => { if (props.open) ghRepos.value = r }, () => {})
    dialog.value?.showModal()
    await nextTick()
    originInput.value?.select()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

/** The user's GitHub repositories; stays undefined (and the button hidden) unless `gh` is signed in. */
const ghRepos = ref<GitHubRepo[]>()
const picking = ref(false)
const filter = ref('')
const filterInput = ref<HTMLInputElement>()
const matches = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return (ghRepos.value ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q))
})
async function togglePicker() {
  picking.value = !picking.value
  if (!picking.value) return
  await nextTick()
  filterInput.value?.focus()
}
function chooseRepo(r: GitHubRepo) {
  origin.value = r.url
  picking.value = false
  originInput.value?.focus()
}

function pick(c: Choice) {
  setupTouched = true
  choice.value = c
}

/** Pre-selects the setup step's choices from the repository's history, unless the user has already made their own. */
function applySuggestion() {
  if (setupTouched) return
  const s = suggestSetup(detection.value?.workflow, !!u.value)
  choice.value = s.contribute
  doneWhen.value = s.doneWhen
  gitTarget.value = s.target || (u.value ? 'upstream/main' : 'origin/main')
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
      await offerSignInIfNeeded()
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

/**
 * A clone can work (through git's own credentials) while GitLab's API still refuses an anonymous reader, which the project's
 * status would only reveal after the wizard is finished. So the access is checked here, and the sign-in opened over step 2.
 */
async function offerSignInIfNeeded() {
  if (!canSignInToGitLab()) return
  // Local paths and GitHub can never need a GitLab sign-in, so they cost no extra request.
  const remote = (url: string) => /^(https?:\/\/|ssh:\/\/|[\w.-]+@)/.test(url) && !/^(https?:\/\/|ssh:\/\/)?([\w.-]+@)?github\.com[/:]/.test(url)
  if (!remote(o.value) && !(u.value && remote(u.value))) return
  try {
    const s = await platform.getRepoStats({ issuesUrl: u.value || o.value, ciUrl: o.value })
    if (s.signInHost && s.authenticated === false && Object.keys(s.errors).length) openGitLabSignIn(s.signInHost)
  } catch { /* the status line says so later; the wizard goes on */ }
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

async function submit() {
  if (step.value === 1) void clone()
  else if (!canAdd.value) return
  else if (step.value === 2) {
    step.value = 3
    await nextTick()
    ;(isWeb.value ? devInput : runInput).value?.select()
  } else {
    // Only the command that was shown is saved; the other is left blank, to be asked for if it is ever needed.
    const dev = isWeb.value ? devCommand.value.trim() : ''
    const run = isWeb.value ? '' : runCommand.value.trim()
    emit('save', o.value, u.value || undefined, dev, contribute.value, doneWhen.value, gitTarget.value.trim(), run, trusted.value)
  }
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="project-title" @cancel.prevent="cancel" @click.self="cancel">
    <form @submit.prevent="submit">
      <h2 id="project-title">{{ title }}</h2>

      <template v-if="step === 1">
        <label>
          {{ t('project.origin') }}
          <span class="row">
            <input class="grow" ref="originInput" v-model="origin" type="text" spellcheck="false" autocomplete="off" placeholder="https://github.com/owner/repo.git" :disabled="cloning" />
            <button v-if="ghRepos" type="button" data-testid="pick-github" :disabled="cloning" @click="togglePicker">{{ t('project.pickGithub') }}</button>
          </span>
          <span class="help">{{ t('project.origin.help') }}</span>
        </label>
        <div v-if="picking && ghRepos" class="picker" role="group" :aria-label="t('project.pickGithub.title')">
          <input ref="filterInput" v-model="filter" type="search" spellcheck="false" autocomplete="off" :placeholder="t('project.pickGithub.filter')" :aria-label="t('project.pickGithub.filter')" @keydown.enter.prevent="matches.length && chooseRepo(matches[0])" />
          <ul>
            <li v-for="r in matches" :key="r.fullName">
              <button type="button" class="repo" @click="chooseRepo(r)">
                <span class="rname">{{ r.fullName }}<span v-if="r.private" class="badge">private</span><span v-if="r.fork" class="badge">fork</span></span>
                <span v-if="r.description" class="help">{{ r.description }}</span>
              </button>
            </li>
            <li v-if="!matches.length" class="help">{{ t('project.pickGithub.empty') }}</li>
          </ul>
        </div>
        <p class="error">{{ originError }}</p>
        <label>
          {{ t('project.upstream') }} <span class="opt">{{ t('common.optional') }}</span>
          <input v-model="upstream" @input="upstreamEdited = true" type="text" spellcheck="false" autocomplete="off" :placeholder="t('project.upstream.placeholder')" :disabled="cloning" />
          <span class="help">{{ t('project.upstream.help') }}</span>
        </label>
        <p class="error">{{ upstreamError }}</p>
        <p v-if="cloning" class="help" role="status">{{ t('project.cloning') }}</p>
        <p v-if="cloneError" class="error" role="alert">{{ cloneError }}<template v-if="errorSignIn"> <button type="button" class="link" data-testid="gitlab-sign-in-wizard" @click="openGitLabSignIn(errorSignIn)">{{ t('gitlab.signInShort') }}</button></template></p>
      </template>

      <template v-if="step === 2">
        <p v-if="reasons.length" class="detected" data-testid="suggested">{{ t('project.reasons', { reasons: reasons.join('; ') }) }}</p>

        <fieldset>
          <legend>{{ t('project.contribute') }}</legend>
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

        <label>
          {{ t('project.target') }}
          <input v-model="gitTarget" @input="setupTouched = true" type="text" spellcheck="false" autocomplete="off" :placeholder="u ? 'upstream/main' : 'origin/main'" />
          <span class="help">{{ t('project.target.help') }}</span>
        </label>
        <p class="error">{{ targetError }}</p>
      </template>

      <template v-if="step === 3">
        <p v-if="detection?.webApp" class="detected" data-testid="detected">{{ t('project.detected.web', { framework: detection.webApp.framework }) }}</p>
        <p v-else-if="detection?.runCommands?.length" class="detected" data-testid="detected">{{ t('project.detected.run') }}</p>
        <p v-else class="detected" data-testid="detected">{{ t('project.detected.none') }}</p>
        <label v-if="isWeb">
          {{ t('project.devCommand') }} <span class="opt">{{ t('common.optional') }}</span>
          <input ref="devInput" v-model="devCommand" type="text" spellcheck="false" autocomplete="off" placeholder="npm run dev" />
          <span class="help">{{ t('project.devCommand.help') }}</span>
        </label>
        <label v-else>
          {{ t('project.runCommand') }} <span class="opt">{{ t('common.optional') }}</span>
          <input ref="runInput" v-model="runCommand" type="text" spellcheck="false" autocomplete="off" placeholder="./gradlew run" data-testid="run-command-input" />
          <span v-if="(detection?.runCommands?.length ?? 0) > 1" class="chips">
            <button v-for="c in detection?.runCommands" :key="c" type="button" class="chip" @click="runCommand = c">{{ c }}</button>
          </span>
          <span class="help">{{ t('project.runCommand.help') }}</span>
        </label>
        <label class="radio trust">
          <input v-model="trusted" type="checkbox" data-testid="trust-project" />
          <span>{{ t('project.trust') }}</span>
        </label>
        <span class="help">{{ t('project.trust.help') }}</span>
      </template>

      <div class="buttons">
        <span class="step">{{ t('project.dlg.step', { n: step }) }}</span>
        <button type="button" @click="cancel">{{ t('common.cancel') }}</button>
        <button v-if="step > 1" type="button" @click="step = step === 3 ? 2 : 1">{{ t('project.back') }}</button>
        <button v-if="step === 1" type="submit" class="primary" :disabled="!urlsOk || cloning">{{ cloning ? t('project.cloningBtn') : t('project.clone') }}</button>
        <button v-else type="submit" class="primary" :disabled="!canAdd">{{ step === 2 ? t('project.next') : t('project.add') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 720px; max-width: 90vw; }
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
.row { display: flex; gap: 8px; }
.picker { border: 1px solid var(--border); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.picker ul { list-style: none; margin: 0; padding: 0; max-height: 220px; overflow-y: auto; }
.picker button.repo { display: flex; flex-direction: column; align-items: flex-start; width: 100%; border: none; background: none; text-align: left; padding: 4px 6px; }
.picker button.repo:hover, .picker button.repo:focus-visible { background: var(--bg-hover); }
.badge { margin-left: 6px; padding: 0 5px; border: 1px solid var(--border); border-radius: 8px; font-size: 0.769rem; color: var(--fg-dim); }
button.link { padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; }
button.small { padding: 1px 8px; font-size: 0.846rem; }
button:disabled { opacity: .5; cursor: default; }
</style>
