<script setup lang="ts">
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * A code editor (CodeMirror 6) with syntax highlighting chosen by file name. Mount it afresh (`:key`) for each file;
 * it keeps its own text and only reports that something changed. The parent asks for the text with getText().
 */
const props = defineProps<{ text: string; path: string; readOnly: boolean; line?: number }>()
const emit = defineEmits<{ change: []; save: [] }>()

const host = ref<HTMLElement>()
let view: EditorView | undefined
const language = new Compartment()
const theme = new Compartment()
const editable = new Compartment()
let observer: MutationObserver | undefined
let gone = false

const isDark = () => document.documentElement.dataset.theme === 'dark'

onMounted(() => {
  // Keep the file's own line endings (CodeMirror would otherwise save "\n" back over a CRLF file).
  const eol = props.text.includes('\r\n') ? [EditorState.lineSeparator.of('\r\n')] : []
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.text,
      extensions: [
        eol,
        basicSetup,
        keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { emit('save'); return true } }, indentWithTab, ...defaultKeymap]),
        editable.of([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
        language.of([]),
        theme.of(isDark() ? oneDark : []),
        EditorView.updateListener.of((u) => { if (u.docChanged) emit('change') }),
      ],
    }),
  })
  observer = new MutationObserver(() => view?.dispatch({ effects: theme.reconfigure(isDark() ? oneDark : []) }))
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const wanted = props.line && Math.min(Math.max(1, props.line), view.state.doc.lines)
  if (wanted) {
    const pos = view.state.doc.line(wanted).from
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
  }

  // Highlighting is loaded on demand, per language, once the file's type is known from its name.
  const desc = LanguageDescription.matchFilename(languages, props.path.slice(props.path.lastIndexOf('/') + 1))
  desc?.load().then((support) => { if (!gone) view?.dispatch({ effects: language.reconfigure(support) }) }, () => {})
})

watch(() => props.readOnly, (ro) => view?.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)]) }))

onBeforeUnmount(() => { gone = true; observer?.disconnect(); view?.destroy() })

defineExpose({
  getText: () => view?.state.doc.toString() ?? props.text,
  focus: () => view?.focus(),
})
</script>

<template>
  <div ref="host" class="code-editor" data-testid="code-editor"></div>
</template>

<style scoped>
.code-editor { height: 100%; min-height: 0; }
.code-editor :deep(.cm-editor) { height: 100%; font-size: 0.923rem; background: var(--bg); color: var(--fg); }
.code-editor :deep(.cm-scroller) { font-family: ui-monospace, monospace; overflow: auto; }
.code-editor :deep(.cm-editor.cm-focused) { outline: 1px solid var(--c-running); }
</style>
