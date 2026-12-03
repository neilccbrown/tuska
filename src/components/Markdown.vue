<script setup lang="ts">
import MarkdownIt from 'markdown-it'
import { computed } from 'vue'

const props = defineProps<{ source: string }>()

// html:false => raw HTML in the text is escaped, never injected. markdown-it also refuses
// javascript:/vbscript:/data: link targets, so v-html below is safe for untrusted model output.
const md = new MarkdownIt({ html: false, linkify: true, breaks: false })

// Open links in a new context (a browser tab, or the system browser from Electron).
const defaultLink = md.renderer.rules.link_open ?? ((tokens, i, opts, _env, self) => self.renderToken(tokens, i, opts))
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  tokens[i].attrSet('target', '_blank')
  tokens[i].attrSet('rel', 'noopener noreferrer')
  return defaultLink(tokens, i, opts, env, self)
}

const html = computed(() => md.render(props.source))
</script>

<template>
  <div class="md" v-html="html" />
</template>

<style scoped>
.md { line-height: 1.5; overflow-wrap: anywhere; }
.md :deep(> :first-child) { margin-top: 0; }
.md :deep(> :last-child) { margin-bottom: 0; }
.md :deep(p), .md :deep(ul), .md :deep(ol), .md :deep(pre), .md :deep(blockquote), .md :deep(table) { margin: 0.6em 0; }
.md :deep(h1), .md :deep(h2), .md :deep(h3), .md :deep(h4) { margin: 1em 0 0.4em; line-height: 1.25; }
.md :deep(h1) { font-size: 1.35em; } .md :deep(h2) { font-size: 1.2em; } .md :deep(h3), .md :deep(h4) { font-size: 1.05em; }
.md :deep(ul), .md :deep(ol) { padding-left: 1.6em; }
.md :deep(li > p) { margin: 0.2em 0; }
.md :deep(code) { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--bg-hover); padding: 0.1em 0.35em; border-radius: 4px; }
.md :deep(pre) { background: var(--bg-hover); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; overflow-x: auto; }
.md :deep(pre code) { background: none; padding: 0; font-size: 0.923rem; }
.md :deep(blockquote) { border-left: 3px solid var(--border); padding-left: 10px; color: var(--fg-dim); }
.md :deep(a) { color: var(--c-running); }
.md :deep(hr) { border: 0; border-top: 1px solid var(--border); }
.md :deep(table) { border-collapse: collapse; display: block; overflow-x: auto; }
.md :deep(th), .md :deep(td) { border: 1px solid var(--border); padding: 4px 8px; }
.md :deep(th) { background: var(--bg-hover); }
</style>
