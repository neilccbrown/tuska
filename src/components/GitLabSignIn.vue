<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { t } from '../i18n'
import { platform, type GitLabAccounts } from '../platform'
import { applicationsPage, gitlabAccessChanged } from '../model/gitlab'

/**
 * Signing in to one GitLab: opens GitLab in the browser, then waits for it to send the browser back to the app. A GitLab
 * without a known Application ID first gets the steps for registering one, and a box to paste it into.
 */
const props = defineProps<{ base: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const host = computed(() => props.base.replace(/^https?:\/\//, ''))

const accounts = ref<GitLabAccounts>()
const current = computed(() => accounts.value?.hosts.find((h) => h.base === props.base))
const builtIn = computed(() => !!accounts.value?.builtIn.includes(props.base))
const knownId = computed(() => current.value?.clientId ?? '')
/** Asks for an Application ID when none is known, or when the user wants to change the one there is. */
const changingId = ref(false)
const askId = computed(() => !!accounts.value && (changingId.value || (!knownId.value && !builtIn.value)))
const clientId = ref('')
/** GitLab secrets start with `gloas-`; pasting one instead of the Application ID is the likeliest mistake. */
const looksLikeSecret = computed(() => clientId.value.trim().startsWith('gloas-'))
const idValid = computed(() => !looksLikeSecret.value && /^[A-Za-z0-9_-]{8,128}$/.test(clientId.value.trim()))

const busy = ref(false)
const waiting = ref(false)
const authorizeUrl = ref('')
const error = ref('')
const copied = ref(false)
let timer: ReturnType<typeof setInterval> | undefined
let gone = false

async function load() {
  accounts.value = await platform.gitlabAccounts?.()
}

async function start() {
  if (busy.value || (askId.value && !idValid.value)) return
  busy.value = true
  error.value = ''
  try {
    const r = await platform.gitlabSignIn!({ url: props.base, ...(askId.value ? { clientId: clientId.value.trim() } : {}) })
    authorizeUrl.value = r.authorizeUrl
    waiting.value = true
    changingId.value = false
    // In the desktop app this opens the system browser; in a browser, a new tab.
    window.open(r.authorizeUrl, '_blank', 'noopener')
    clearInterval(timer)
    timer = setInterval(poll, 1000)
  } catch (e: any) {
    error.value = String(e?.message ?? e)
  } finally {
    busy.value = false
  }
}

async function poll() {
  try {
    await load()
  } catch { return } // the backend restarting: ask again next time
  if (gone) return
  const h = current.value
  if (!h || h.waiting) return
  clearInterval(timer)
  waiting.value = false
  if (h.signedIn && !h.error) {
    gitlabAccessChanged()
    emit('close')
  } else error.value = h.error ?? ''
}

async function copyUri() {
  if (!accounts.value) return
  await navigator.clipboard?.writeText(accounts.value.redirectUri).catch(() => {})
  copied.value = true
  setTimeout(() => { copied.value = false }, 1500)
}

function changeId() {
  changingId.value = true
  clientId.value = knownId.value
}

onMounted(async () => {
  dialog.value?.showModal()
  try { await load() } catch (e: any) { error.value = String(e?.message ?? e) }
  clientId.value = knownId.value
  await nextTick()
  dialog.value?.querySelector<HTMLElement>('input, button.primary')?.focus()
})
onUnmounted(() => { gone = true; clearInterval(timer) })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="gitlab-title" data-testid="gitlab-sign-in" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <form class="box" @submit.prevent="start">
      <h2 id="gitlab-title">{{ t('gitlab.title', { host }) }}</h2>
      <p class="hint">{{ t('gitlab.intro', { host }) }}</p>
      <template v-if="askId && accounts">
        <p>{{ t('gitlab.register', { host }) }}</p>
        <ol>
          <li><a :href="applicationsPage(base)" target="_blank" rel="noopener noreferrer">{{ t('gitlab.register.open', { host }) }}</a></li>
          <li>
            {{ t('gitlab.register.add') }}
            <span class="uri"><code data-testid="gitlab-redirect-uri">{{ accounts.redirectUri }}</code> <button type="button" class="small" @click="copyUri">{{ copied ? t('gitlab.copied') : t('gitlab.copy') }}</button></span>
          </li>
          <li>{{ t('gitlab.register.scope', { scope: accounts.scope }) }}</li>
          <li>{{ t('gitlab.register.paste') }}</li>
        </ol>
        <label class="stack">
          <span>{{ t('gitlab.clientId') }}</span>
          <input v-model="clientId" type="text" spellcheck="false" autocomplete="off" :disabled="busy">
        </label>
        <span v-if="looksLikeSecret" class="error" role="alert" data-testid="gitlab-secret-warning">{{ t('gitlab.clientId.secret') }}</span>
        <span v-else-if="clientId.trim() && !idValid" class="error">{{ t('gitlab.clientId.invalid') }}</span>
        <p v-else class="warn" data-testid="gitlab-id-warning">{{ t('gitlab.clientId.warn') }}</p>
      </template>
      <p v-else-if="knownId && !current?.builtInClient" class="hint">
        {{ t('gitlab.clientId.using', { id: `${knownId.slice(0, 8)}…` }) }}
        <button type="button" class="link" @click="changeId">{{ t('gitlab.clientId.change') }}</button>
      </p>
      <p v-if="waiting" role="status" data-testid="gitlab-waiting">
        {{ t('gitlab.waiting') }}
        <a :href="authorizeUrl" target="_blank" rel="noopener noreferrer">{{ t('gitlab.openAgain') }}</a>
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="buttons">
        <button type="button" @click="emit('close')">{{ t('common.cancel') }}</button>
        <button type="submit" class="primary" :disabled="busy || !accounts || (askId && !idValid)">{{ waiting ? t('gitlab.retry') : t('gitlab.signIn') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 520px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; }
h2 { margin: 0; font-size: 1.154rem; }
p, ol { margin: 0; }
ol { padding-left: 1.4em; display: flex; flex-direction: column; gap: 4px; }
.hint { color: var(--fg-dim); }
.stack { display: flex; flex-direction: column; gap: 4px; }
.uri { display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }
code { overflow-wrap: anywhere; user-select: all; }
input { font: inherit; padding: 4px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--fg); }
.error { color: var(--c-error); }
.warn { font-weight: 600; }
.buttons { display: flex; justify-content: flex-end; gap: 8px; }
button { font: inherit; padding: 5px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button.small { padding: 1px 8px; }
button.link { padding: 0; border: none; background: none; color: var(--c-running); text-decoration: underline; }
button.primary { border-color: var(--c-running); color: var(--c-running); }
button:disabled { opacity: .6; cursor: default; }
</style>
