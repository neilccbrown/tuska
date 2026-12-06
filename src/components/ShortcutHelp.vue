<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { t, type MessageKey } from '../i18n'
import { isMac, SHORTCUTS, shortcutLabel } from '../model/shortcuts'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const mac = isMac()

watch(() => props.open, async (o) => {
  await nextTick()
  if (o && !dialog.value?.open) dialog.value?.showModal()
  else if (!o && dialog.value?.open) dialog.value.close()
}, { immediate: true })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="shortcuts-title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <h2 id="shortcuts-title">{{ t('shortcuts.title') }}</h2>
      <table>
        <caption class="sr-only">{{ t('shortcuts.title') }}</caption>
        <thead class="sr-only"><tr><th>{{ t('shortcuts.action') }}</th><th>{{ t('shortcuts.keys') }}</th></tr></thead>
        <tbody>
          <tr v-for="s in SHORTCUTS" :key="s.id">
            <td>{{ t(`shortcut.${s.id}` as MessageKey) }}</td>
            <td><kbd>{{ shortcutLabel(s, mac) }}</kbd><template v-if="s.id === 'help'"> {{ t('shortcuts.or') }} <kbd>?</kbd></template><template v-if="s.id === 'interrupt'"> {{ t('shortcuts.or') }} <kbd>Esc Esc</kbd></template></td>
          </tr>
          <tr><td>{{ t('shortcut.rowMenu') }}</td><td><kbd>→</kbd> {{ t('shortcuts.or') }} <kbd>Shift+F10</kbd> {{ t('shortcuts.or') }} <kbd>Menu</kbd></td></tr>
          <tr><td>{{ t('shortcut.listNav') }}</td><td><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Home</kbd> <kbd>End</kbd></td></tr>
        </tbody>
      </table>
      <div class="buttons"><button autofocus @click="emit('close')">{{ t('common.close') }}</button></div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 520px; max-width: 90vw; }
dialog::backdrop { background: rgba(0, 0, 0, .4); }
.box { padding: 16px 20px; }
h2 { margin: 0 0 10px; font-size: 1.15rem; }
table { border-collapse: collapse; width: 100%; }
td { padding: 4px 0; vertical-align: top; }
td:first-child { padding-right: 16px; }
kbd { font: 0.923rem ui-monospace, monospace; padding: 1px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); white-space: nowrap; }
.buttons { display: flex; justify-content: flex-end; margin-top: 12px; }
button { font: inherit; padding: 4px 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
</style>
