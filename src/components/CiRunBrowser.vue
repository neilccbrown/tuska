<script setup lang="ts">
import { t } from '../i18n'
import type { CiRun } from '../platform'
import CiRunSection from './CiRunSection.vue'

/** Repositories whose CI runs to show, one section each, top to bottom. */
defineProps<{ sources: { label: string; url: string }[]; projectName: string }>()
const emit = defineEmits<{ pick: [run: CiRun]; cancel: [] }>()
</script>

<template>
  <div class="ci-runs">
    <div class="head">
      <button class="close" type="button" :aria-label="t('issues.cancel.aria')" :title="t('common.cancel')" @click="emit('cancel')">✕</button>
      <h2>{{ t('ciRuns.title') }}</h2>
      <p class="sub">{{ projectName }}</p>
    </div>
    <CiRunSection v-for="s in sources" :key="s.url" :url="s.url" :label="sources.length > 1 ? s.label : undefined" @pick="emit('pick', $event)" />
  </div>
</template>

<style scoped>
.ci-runs { display: flex; flex-direction: column; height: 100%; }
.head { position: relative; flex: none; padding: 16px 20px 10px; border-bottom: 1px solid var(--border); }
.close { position: absolute; top: 12px; right: 16px; padding: 2px 8px; font: inherit; cursor: pointer; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-hover); color: var(--fg); }
.close:hover { border-color: var(--c-running); }
h2 { margin: 0 0 4px; font-size: 1.154rem; }
.sub { margin: 0; color: var(--fg-dim); font-size: 0.923rem; }
</style>
