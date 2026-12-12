<script setup lang="ts">
import { ref } from 'vue'
import { t } from '../i18n'
import { signIn } from '../model/signIn'

/** Shown instead of the app when the backend wants a password (remote mode). A good password reloads the page into the app. */
const password = ref('')
const busy = ref(false)
const error = ref('')

async function submit() {
  if (busy.value || !password.value) return
  busy.value = true
  error.value = ''
  const r = await signIn(password.value)
  if (r.ok) return location.reload()
  busy.value = false
  password.value = ''
  error.value = r.reason === 'wrong' ? t('signin.wrong')
    : r.reason === 'throttled' ? t('signin.throttled', { minutes: String(Math.max(1, Math.ceil((r.retryAfterSec ?? 60) / 60))) })
    : t('signin.error')
}
</script>

<template>
  <main class="signin">
    <form @submit.prevent="submit">
      <h1>Tuska</h1>
      <p>{{ t('signin.intro') }}</p>
      <label>
        {{ t('signin.password') }}
        <input v-model="password" type="password" autocomplete="current-password" autofocus required />
      </label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" class="primary" :disabled="busy || !password">{{ t('signin.submit') }}</button>
    </form>
  </main>
</template>

<style scoped>
.signin { min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); }
form { display: flex; flex-direction: column; gap: 0.75rem; width: min(22rem, 90vw); }
h1 { margin: 0; }
p { margin: 0; color: var(--fg-dim); }
label { display: flex; flex-direction: column; gap: 0.25rem; }
input { padding: 0.4rem; font: inherit; }
.error { color: var(--danger); }
</style>
