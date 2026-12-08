<script setup lang="ts">
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { lintKeymap } from '@codemirror/lint'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { tags } from '@lezer/highlight'
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
  keymap, lineNumbers, rectangularSelection,
} from '@codemirror/view'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * A code editor (CodeMirror 6) with syntax highlighting chosen by file name. Mount it afresh (`:key`) for each file;
 * it keeps its own text and only reports that something changed. The parent asks for the text with getText().
 */
const props = defineProps<{ text: string; path: string; readOnly: boolean; line?: number; scroll?: number }>()
const emit = defineEmits<{ change: []; save: []; scroll: [top: number] }>()

const host = ref<HTMLElement>()
let view: EditorView | undefined
const language = new Compartment()
const theme = new Compartment()
const highlight = new Compartment()
const editable = new Compartment()
let observer: MutationObserver | undefined
let gone = false

/** Markdown (and other) headings in colour, by level. The colours follow the app theme, so they suit light and dark. */
const headings = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.heading1, tags.heading2], color: 'var(--c-running)', fontWeight: 'bold', textDecoration: 'none' },
  { tag: tags.heading3, color: 'var(--c-done)', fontWeight: 'bold', textDecoration: 'none' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], color: 'var(--c-await-text)', fontWeight: 'bold', textDecoration: 'none' },
]))

const isDark = () => document.documentElement.dataset.theme === 'dark'
const isVdu = () => document.documentElement.dataset.theme === 'vdu'

/** VDU mode keeps code green, telling syntax apart by brightness, weight and slant. */
const vduHighlight = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--fg-dim)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.tagName, tags.strong], color: 'var(--c-running)', fontWeight: 'bold' },
  { tag: [tags.string, tags.regexp, tags.number, tags.bool], color: '#b8ffcc' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], textDecoration: 'underline' },
  { tag: tags.invalid, color: 'var(--c-error)' },
])
const vduTheme = EditorView.theme({
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--fg-dim)', borderColor: 'var(--border)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--bg-hover)' },
  '.cm-cursor': { borderLeft: '0.6em solid color-mix(in srgb, var(--fg) 70%, transparent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--bg-selected)' },
}, { dark: true })

/** One highlight style at a time: the light default would otherwise override One Dark's colours and be unreadable. */
const lightHighlight = () => isDark() ? [] : syntaxHighlighting(isVdu() ? vduHighlight : defaultHighlightStyle)
// One Dark's grey gutter leaves the line numbers short of 4.5:1, so it takes the app's backgrounds instead.
const darkTheme = () => isVdu() ? vduTheme : isDark()
  ? [EditorView.theme({ '.cm-gutters': { backgroundColor: 'var(--bg)' }, '.cm-activeLineGutter': { backgroundColor: 'var(--bg-hover)' } }), oneDark]
  : []

onMounted(() => {
  // Keep the file's own line endings (CodeMirror would otherwise save "\n" back over a CRLF file).
  const eol = props.text.includes('\r\n') ? [EditorState.lineSeparator.of('\r\n')] : []
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.text,
      extensions: [
        eol,
        // basicSetup minus code folding (no fold gutter or fold keys), plus word wrap.
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        highlight.of(lightHighlight()),
        headings,
        keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { emit('save'); return true } }, indentWithTab, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, ...lintKeymap]),
        editable.of([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
        language.of([]),
        theme.of(darkTheme()),
        EditorView.updateListener.of((u) => { if (u.docChanged) emit('change') }),
      ],
    }),
  })
  observer = new MutationObserver(() => view?.dispatch({ effects: [highlight.reconfigure(lightHighlight()), theme.reconfigure(darkTheme())] }))
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const wanted = props.line && Math.min(Math.max(1, props.line), view.state.doc.lines)
  if (wanted) {
    const pos = view.state.doc.line(wanted).from
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
  }

  if (props.scroll) {
    const top = props.scroll
    requestAnimationFrame(() => { if (!gone && view) view.scrollDOM.scrollTop = top })
  }
  view.scrollDOM.addEventListener('scroll', () => { if (view) emit('scroll', view.scrollDOM.scrollTop) }, { passive: true })

  // Highlighting is loaded on demand, per language, once the file's type is known from its name.
  const desc = LanguageDescription.matchFilename(languages, props.path.slice(props.path.lastIndexOf('/') + 1))
  desc?.load().then((support) => { if (!gone) view?.dispatch({ effects: language.reconfigure(support) }) }, () => {})
})

watch(() => props.readOnly, (ro) => view?.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)]) }))

onBeforeUnmount(() => { gone = true; observer?.disconnect(); view?.destroy() })

defineExpose({
  getText: () => view?.state.doc.toString() ?? props.text,
  getScroll: () => view?.scrollDOM.scrollTop ?? 0,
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
