import { ref } from 'vue'

/** The time, refreshed every few seconds, for displays that change as it passes. */
export const now = ref(Date.now())
setInterval(() => { now.value = Date.now() }, 5000)
