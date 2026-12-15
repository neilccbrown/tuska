<script setup lang="ts">
import { unifiedMergeView } from '@codemirror/merge'
import { defaultHighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView, lineNumbers } from '@codemirror/view'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n'
import { platform } from '../platform'
import type { RepoDiffFile } from '../platform/types'

/**
 * The changes behind a task's +/- counts: every file the count was calculated from, as a unified diff (CodeMirror's
 * merge view) of the base against the checkout's current text. Loaded each time it opens.
 */
const props = defineProps<{ open: boolean; cwd: string; target?: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const files = ref<RepoDiffFile[]>()
const error = ref('')
const hosts = ref<HTMLElement[]>([])
let views: EditorView[] = []
let run = 0
/** Unchanged lines kept around each change; longer stretches between changes fold away (click to expand), as on GitHub. */
const CONTEXT_LINES = 10

const destroy = () => { for (const v of views) v.destroy(); views = [] }

async function load() {
  const mine = ++run
  files.value = undefined
  error.value = ''
  destroy()
  try {
    const got = await platform.getRepoDiff(props.cwd, props.target)
    if (mine !== run) return
    files.value = got
  } catch (e) {
    if (mine === run) error.value = (e as Error).message
    return
  }
  await nextTick()
  if (mine !== run) return
  const dark = ['dark', 'vdu'].includes(document.documentElement.dataset.theme ?? '')
  files.value.forEach((f, i) => {
    const parent = hosts.value[i]
    const language = new Compartment()
    if (f.skipped || !parent) return
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: f.after,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          lineNumbers(),
          language.of([]),
          dark ? oneDark : syntaxHighlighting(defaultHighlightStyle),
          EditorView.theme({ '&': { fontSize: '0.85rem' }, '.cm-scroller': { fontFamily: 'ui-monospace, monospace' } }),
          unifiedMergeView({ original: f.before, mergeControls: false, gutter: true, highlightChanges: true, collapseUnchanged: { margin: CONTEXT_LINES, minSize: CONTEXT_LINES }, syntaxHighlightDeletions: true }),
        ],
      }),
    })
    views.push(view)
    const name = (f.path.split('/').pop() ?? f.path)
    LanguageDescription.matchFilename(languages, name)?.load().then((support) => {
      if (run === mine) view.dispatch({ effects: language.reconfigure(support) })
    }, () => {})
  })
}

watch(() => props.open, async (o) => {
  await nextTick()
  if (o && !dialog.value?.open) { dialog.value?.showModal(); void load() }
  else if (!o) { run++; destroy(); if (dialog.value?.open) dialog.value.close() }
}, { immediate: true })

onBeforeUnmount(() => { run++; destroy() })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="diffview-title" data-testid="diff-dialog" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <div class="box">
      <h2 id="diffview-title">{{ t('diffview.title') }}</h2>
      <div class="body">
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-else-if="!files" class="dim" role="status">{{ t('diffview.loading') }}</p>
        <p v-else-if="!files.length" class="dim">{{ t('diffview.empty') }}</p>
        <section v-for="(f, i) in files" v-else :key="f.path" class="file" data-testid="diff-file">
          <h3>{{ f.path }}<small v-if="f.from"> — {{ t('diffview.renamed', { from: f.from }) }}</small></h3>
          <p v-if="f.skipped" class="dim">{{ t(f.skipped === 'binary' ? 'diffview.binary' : 'diffview.large') }}</p>
          <div v-else :ref="(el) => { if (el) hosts[i] = el as HTMLElement }" class="host"></div>
        </section>
      </div>
      <div class="buttons"><button autofocus @click="emit('close')">{{ t('common.close') }}</button></div>
    </div>
  </dialog>
</template>

<style scoped>
dialog { border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 0; width: 960px; max-width: 94vw; height: 85vh; }
dialog::backdrop { background: rgba(0, 0, 0, 0.4); }
.box { display: flex; flex-direction: column; height: 100%; padding: 1rem; box-sizing: border-box; }
h2 { margin: 0 0 0.75rem; font-size: 1.1rem; }
.body { flex: 1; min-height: 0; overflow: auto; }
.file { margin-bottom: 1rem; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.file h3 { margin: 0; padding: 0.35rem 0.6rem; font: 0.85rem ui-monospace, monospace; background: var(--bg-hover); }
.file h3 small { font-weight: normal; color: var(--fg-dim); }
.dim { color: var(--fg-dim); padding: 0 0.6rem; }
.error { color: var(--c-error); }
.buttons { display: flex; justify-content: flex-end; margin-top: 0.75rem; }
</style>
