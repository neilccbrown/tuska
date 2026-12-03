<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { locale, t } from '../i18n'
import { usage } from '../model/store'
import { burnRate, formatDuration, windowExpired } from '../model/usage'

// A clock that ticks, so the countdown stays current without any new readings.
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { timer = setInterval(() => (now.value = Date.now()), 30_000) })
onBeforeUnmount(() => clearInterval(timer))

const five = computed(() => usage.value.fiveHour)
const seven = computed(() => usage.value.sevenDay)
const fiveExpired = computed(() => windowExpired(five.value, now.value))
const sevenExpired = computed(() => windowExpired(seven.value, now.value))

const pct = (u: number) => Math.round(u * 100)
const resetIn = computed(() => (five.value && !fiveExpired.value ? formatDuration(five.value.resetsAt * 1000 - now.value) : undefined))
const rate = computed(() => (fiveExpired.value ? undefined : burnRate(five.value)))
/** An even pace uses 20% of the 5-hour window each hour. */
const fast = computed(() => (rate.value ?? 0) > 20)
const level = computed(() => {
  const u = five.value && !fiveExpired.value ? five.value.utilization : 0
  return u >= 0.9 ? 'high' : u >= 0.7 ? 'mid' : 'ok'
})
const weeklyReset = computed(() =>
  seven.value && !sevenExpired.value
    ? new Date(seven.value.resetsAt * 1000).toLocaleString(locale.value, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : undefined)

const title = computed(() => {
  const f = five.value
  if (!f) return 'No usage reading yet. It appears after the first prompt runs.'
  const lines = [`Read at ${new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. This is your whole account, including any other Claude use, in whole percent.`]
  if (fiveExpired.value) lines.push('That 5-hour window has since reset; a new reading arrives with the next prompt.')
  else if (rate.value !== undefined) {
    lines.push(`Pace: ${rate.value.toFixed(0)}% per hour so far (an even pace is 20%).`)
    const hoursLeft = (100 - f.utilization * 100) / rate.value
    const untilReset = (f.resetsAt * 1000 - now.value) / 3_600_000
    if (rate.value > 0 && hoursLeft < untilReset) lines.push(`At this pace you would run out in ${formatDuration(hoursLeft * 3_600_000)}, before the window resets in ${formatDuration(untilReset * 3_600_000)}.`)
  }
  return lines.join('\n')
})
</script>

<template>
  <div class="usage" :title="title">
    <div class="line five">
      <span class="label">5h</span>
      <template v-if="five && !fiveExpired">
        <span class="bar" :class="level" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="pct(five.utilization)" :aria-label="t('usage.fiveHour')">
          <span class="fill" :style="{ width: pct(five.utilization) + '%' }" />
        </span>
        <span class="pct">{{ pct(five.utilization) }}%</span>
        <span class="dim reset">{{ t('usage.resetsIn', { time: resetIn ?? '' }) }}</span>
        <span v-if="rate !== undefined" class="rate" :class="{ fast }">· {{ Math.round(rate) }}%/h</span>
      </template>
      <span v-else-if="five" class="dim">{{ t('usage.windowReset') }}</span>
      <span v-else class="dim">{{ t('usage.noReading') }}</span>
    </div>
    <div v-if="seven" class="line week">
      <span class="label">7d</span>
      <template v-if="!sevenExpired">
        <span class="pct">{{ pct(seven.utilization) }}%</span>
        <span class="dim">{{ t('usage.resetsAt', { when: weeklyReset ?? '' }) }}</span>
      </template>
      <span v-else class="dim">{{ t('usage.weekWindowReset') }}</span>
    </div>
  </div>
</template>

<style scoped>
.usage { padding: 8px 10px; border-bottom: 1px solid var(--border); font-size: 0.923rem; display: flex; flex-direction: column; gap: 4px; }
.line { display: flex; align-items: center; gap: 6px; white-space: nowrap; overflow: hidden; }
.label { font-weight: 600; color: var(--fg-dim); width: 18px; }
.line > :not(.bar) { flex: none; }
.bar { flex: 0 1 70px; min-width: 10px; height: 8px; border-radius: 4px; background: var(--bg-hover); border: 1px solid var(--border); overflow: hidden; display: inline-block; }
.fill { display: block; height: 100%; background: var(--c-done); transition: width .3s; }
.bar.mid .fill { background: var(--c-await); }
.bar.high .fill { background: var(--c-error); }
.pct { font-variant-numeric: tabular-nums; font-weight: 600; }
.dim { color: var(--fg-dim); }
.rate.fast { color: var(--c-await); }
.week .dim, .week .pct { font-weight: 400; color: var(--fg-dim); }
</style>
