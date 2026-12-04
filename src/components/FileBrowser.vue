<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { t } from '../i18n'
import { treeRows } from '../model/fileTree'
import { platform } from '../platform'

const props = defineProps<{ projectName: string; gitUrl: string }>()
const emit = defineEmits<{ close: [] }>()

const files = ref<string[]>([])
const loading = ref(true)
const error = ref('')
const open = ref(new Set<string>())
const rows = computed(() => treeRows(files.value, open.value))

function toggle(path: string) {
  const s = new Set(open.value)
  s.has(path) ? s.delete(path) : s.add(path)
  open.value = s
}

let gone = false
async function load() {
  loading.value = true
  error.value = ''
  try {
    const list = await platform.listProjectFiles(props.gitUrl)
    if (!gone) files.value = list
  } catch (e: any) {
    if (!gone) error.value = String(e?.message ?? e)
  } finally {
    if (!gone) loading.value = false
  }
}
onMounted(load)
onUnmounted(() => { gone = true })
</script>

<template>
  <div class="files">
    <div class="head">
      <button class="close" type="button" :aria-label="t('files.close')" :title="t('common.close')" @click="emit('close')">✕</button>
      <h2>{{ t('files.title') }}</h2>
      <p class="sub">{{ projectName }}<template v-if="!loading && !error"> · {{ t('files.count', { n: files.length }) }}</template></p>
    </div>
    <div class="tree" role="tree" :aria-label="t('files.title')">
      <p v-if="loading" class="empty">{{ t('files.loading') }}</p>
      <p v-else-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="!files.length" class="empty">{{ t('files.empty') }}</p>
      <template v-else>
        <div
          v-for="r in rows"
          :key="(r.dir ? 'd:' : 'f:') + r.path"
          class="row"
          :class="{ dir: r.dir }"
          role="treeitem"
          :aria-level="r.depth + 1"
          :aria-expanded="r.dir ? open.has(r.path) : undefined"
          :style="{ paddingLeft: `${r.depth * 16 + 6}px` }"
          :tabindex="r.dir ? 0 : -1"
          @click="r.dir && toggle(r.path)"
          @keydown.enter="r.dir && toggle(r.path)"
          @keydown.space.prevent="r.dir && toggle(r.path)"
        >
          <span class="twisty" aria-hidden="true">{{ r.dir ? (open.has(r.path) ? '▾' : '▸') : '' }}</span>{{ r.name }}
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.files { display: flex; flex-direction: column; height: 100%; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; font: inherit; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
.close:hover { border-color: var(--c-running); }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.sub { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
.tree { flex: 1; min-height: 0; overflow: auto; padding: 8px 14px 16px; font-family: ui-monospace, monospace; font-size: 0.923rem; }
.row { padding-top: 2px; padding-bottom: 2px; white-space: nowrap; }
.row.dir { cursor: pointer; font-weight: 600; }
.row.dir:hover { background: var(--bg-hover); }
.twisty { display: inline-block; width: 1.2em; color: var(--fg-dim); }
.empty { color: var(--fg-dim); }
.error { color: var(--c-error); }
</style>
