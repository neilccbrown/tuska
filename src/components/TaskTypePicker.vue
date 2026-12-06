<script setup lang="ts">
import { t as tr, type MessageKey } from '../i18n'
import { taskTypes, type TaskTypeId } from '../model/taskTypes'
const emit = defineEmits<{ pick: [type: TaskTypeId]; editFile: [] }>()
const guided = taskTypes.filter((t) => t.id !== 'prompt')
</script>

<template>
  <div class="picker">
    <h3>{{ tr('picker.title') }}</h3>
    <div class="types">
      <button v-for="t in guided" :key="t.id" @click="emit('pick', t.id)">
        <strong>{{ tr(`type.${t.id}.label` as MessageKey) }}</strong>
        <span>{{ tr(`type.${t.id}.desc` as MessageKey) }}</span>
      </button>
      <button @click="emit('editFile')">
        <strong>{{ tr('picker.editFile') }}</strong>
        <span>{{ tr('picker.editFile.desc') }}</span>
      </button>
    </div>
    <p class="or">{{ tr('picker.or') }}</p>
  </div>
</template>

<style scoped>
h3 { margin: 0 0 12px; font-size: 1.077rem; font-weight: 600; }
.types { display: flex; flex-wrap: wrap; gap: 10px; }
button { font: inherit; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; width: 200px; padding: 12px 14px; text-align: left; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button:hover, button:focus-visible { border-color: var(--c-running); outline: none; }
.or { margin: 14px 0 6px; color: var(--fg-dim); font-size: 0.923rem; }
span { color: var(--fg-dim); font-size: 0.923rem; }
</style>
