<script setup lang="ts">
import { taskTypes, type TaskTypeId } from '../model/taskTypes'
const emit = defineEmits<{ pick: [type: TaskTypeId]; freeText: [text: string] }>()
const guided = taskTypes.filter((t) => t.id !== 'prompt')
</script>

<template>
  <div class="picker">
    <h3>What kind of task is this?</h3>
    <div class="types">
      <button v-for="t in guided" :key="t.id" @click="emit('pick', t.id)">
        <strong>{{ t.label }}</strong>
        <span>{{ t.description }}</span>
      </button>
    </div>
    <p class="or">or enter free text prompt below</p>
    <!-- The first keystroke turns this into a free text task and moves the text into the chat's prompt box. -->
    <textarea rows="3" spellcheck="true" aria-label="Free text prompt" placeholder="Describe what you want done"
      @input="emit('freeText', ($event.target as HTMLTextAreaElement).value)" />
  </div>
</template>

<style scoped>
h3 { margin: 0 0 12px; font-size: 1.077rem; font-weight: 600; }
.types { display: flex; flex-wrap: wrap; gap: 10px; }
button { font: inherit; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; width: 200px; padding: 12px 14px; text-align: left; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-hover); color: var(--fg); cursor: pointer; }
button:hover, button:focus-visible { border-color: var(--c-running); outline: none; }
.or { margin: 14px 0 6px; color: var(--fg-dim); font-size: 0.923rem; }
textarea { width: 100%; max-width: 630px; box-sizing: border-box; resize: none; font: inherit; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); }
textarea:focus { outline: 2px solid var(--c-running); outline-offset: -1px; }
span { color: var(--fg-dim); font-size: 0.923rem; }
</style>
