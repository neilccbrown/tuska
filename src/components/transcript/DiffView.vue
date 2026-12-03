<script setup lang="ts">
defineProps<{ lines: string[] }>()
const cls = (l: string) => (l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx')
</script>

<template>
  <pre class="diff"><span v-for="(l, i) in lines" :key="i" :class="cls(l)">{{ l }}
</span></pre>
</template>

<style scoped>
.diff { margin: 0; font: 0.923rem ui-monospace, monospace; overflow: auto; max-height: 320px; padding: 6px 0; }
span { display: block; padding: 0 10px; white-space: pre; }
.add { background: color-mix(in srgb, var(--c-done) 18%, transparent); }
.del { background: color-mix(in srgb, var(--c-error) 18%, transparent); }
.hunk { color: var(--fg-dim); }
</style>
