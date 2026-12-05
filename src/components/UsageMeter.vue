<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { locale, t } from '../i18n'
import { usage } from '../model/store'
import { burnRate, dayRate, formatDuration, paceLevel, SEVEN_DAYS_S, windowExpired, windowProgress, type UsageWindow } from '../model/usage'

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
const rate = computed(() => (fiveExpired.value ? undefined : burnRate(five.value, usage.value.history)))
/** An even pace uses 20% of the 5-hour window each hour. */
const fast = computed(() => paceLevel(rate.value) !== undefined)
/** Well past an even pace (over 25% faster): shown red rather than yellow. */
const veryFast = computed(() => paceLevel(rate.value) === 'very-fast')
/** Share of the 5 hours that has passed, in whole percent. */
const elapsed = computed(() => (five.value ? Math.round(windowProgress(five.value, now.value) * 100) : 0))
/** Usage against time: under the time bar is fine, about level is borderline, ahead of it is burning too fast. */
const level = computed(() => {
  if (!five.value) return 'ok'
  const diff = pct(five.value.utilization) - elapsed.value
  return diff > 3 ? 'high' : diff >= -3 ? 'mid' : 'ok'
})
const weekRate = computed(() => (sevenExpired.value ? undefined : dayRate(seven.value, usage.value.weekHistory)))
/** An even pace uses a seventh of the week's allowance each day. */
const weekFast = computed(() => (weekRate.value ?? 0) > 100 / 7)
const weekVeryFast = computed(() => (weekRate.value ?? 0) > (100 / 7) * 1.25)
const weekElapsed = computed(() => (seven.value ? Math.round(windowProgress(seven.value, now.value, SEVEN_DAYS_S) * 100) : 0))
const weekLevel = computed(() => {
  if (!seven.value) return 'ok'
  const diff = pct(seven.value.utilization) - weekElapsed.value
  return diff > 3 ? 'high' : diff >= -3 ? 'mid' : 'ok'
})
const weeklyReset = computed(() =>
  seven.value && !sevenExpired.value
    ? new Date(seven.value.resetsAt * 1000).toLocaleString(locale.value, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : undefined)

const usedTitle = (u: number, el: number, reset: string | undefined) =>
  `Used ${u}%, ${el}% of window elapsed. This includes your entire account usage.` + (reset ? `\n${reset}` : '')
const fiveTitle = computed(() => {
  if (!five.value) return 'No usage reading yet. It appears after the first prompt runs.'
  if (fiveExpired.value) return 'That 5-hour window has since reset; a new reading arrives with the next prompt.'
  return usedTitle(pct(five.value.utilization), elapsed.value, resetIn.value ? t('usage.resetsIn', { time: resetIn.value }) : undefined)
})
const weekTitle = computed(() => {
  if (!seven.value) return ''
  if (sevenExpired.value) return 'That 7-day window has since reset; a new reading arrives with the next prompt.'
  return usedTitle(pct(seven.value.utilization), weekElapsed.value, weeklyReset.value ? t('usage.resetsAt', { when: weeklyReset.value }) : undefined)
})

/** Pace tooltip: the current rate against an even one, and whether the window would run out before it resets. */
function paceTitle(w: UsageWindow | undefined, r: number | undefined, unit: 'hour' | 'day', evenPace: number, unitMs: number, lookback: string): string | undefined {
  if (!w || r === undefined) return undefined
  const lines = [`Pace: ${r.toFixed(0)}% per ${unit} over the last ${lookback} at most (an even pace is ${evenPace}%).`]
  const unitsLeft = (100 - w.utilization * 100) / r
  const untilReset = (w.resetsAt * 1000 - now.value) / unitMs
  if (unitsLeft < untilReset) lines.push(`At this pace you would run out in ${formatDuration(unitsLeft * unitMs)}, before the window resets in ${formatDuration(untilReset * unitMs)}.`)
  return lines.join('\n')
}
const fivePaceTitle = computed(() => paceTitle(five.value, rate.value, 'hour', 20, 3_600_000, 'hour'))
const weekPaceTitle = computed(() => paceTitle(seven.value, weekRate.value, 'day', 14.3, 86_400_000, 'day'))
</script>

<template>
  <div class="usage">
    <span class="brand" aria-hidden="true">CLAUDE</span>
    <div class="body">
    <div class="line five">
      <span class="label" :title="fiveTitle">5h</span>
      <template v-if="five && !fiveExpired">
        <span class="bars" :class="level" :title="fiveTitle" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="pct(five.utilization)" :aria-label="t('usage.fiveHour')">
          <span class="track use"><span class="fill" :style="{ width: pct(five.utilization) + '%' }" /></span>
          <span class="track time"><span class="fill" :style="{ width: elapsed + '%' }" /></span>
        </span>
        <span class="pct" :title="fiveTitle">{{ pct(five.utilization) }}/{{ elapsed }}%</span>
        <span v-if="rate !== undefined" class="rate" :title="fivePaceTitle" :class="{ fast, 'very-fast': veryFast }">· {{ Math.round(rate) }}%/h</span>
      </template>
      <span v-else-if="five" class="dim" :title="fiveTitle">{{ t('usage.windowReset') }}</span>
      <span v-else class="dim">{{ t('usage.noReading') }}</span>
    </div>
    <div v-if="seven" class="line week">
      <span class="label" :title="weekTitle">7d</span>
      <template v-if="!sevenExpired">
        <span class="bars" :class="weekLevel" :title="weekTitle" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="pct(seven.utilization)" :aria-label="t('usage.sevenDay')">
          <span class="track use"><span class="fill" :style="{ width: pct(seven.utilization) + '%' }" /></span>
          <span class="track time"><span class="fill" :style="{ width: weekElapsed + '%' }" /></span>
        </span>
        <span class="pct" :title="weekTitle">{{ pct(seven.utilization) }}/{{ weekElapsed }}%</span>
        <span v-if="weekRate !== undefined" class="rate" :title="weekPaceTitle" :class="{ fast: weekFast, 'very-fast': weekVeryFast }">· {{ Math.round(weekRate) }}%/d</span>
      </template>
      <span v-else class="dim" :title="weekTitle">{{ t('usage.weekWindowReset') }}</span>
    </div>
    </div>
  </div>
</template>

<style scoped>
.usage { padding: 0 10px 0 0; border-bottom: 1px solid var(--border); font-size: 0.923rem; display: flex; flex-direction: row; align-items: stretch; gap: 8px; }
.brand { flex: none; display: flex; align-items: center; justify-content: center; writing-mode: vertical-rl; transform: rotate(180deg); padding: 0 3px; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.15em; color: var(--fg-dim); background: var(--bg-hover); user-select: none; }
.body { flex: 1; min-width: 0; padding: 8px 0; display: flex; flex-direction: column; gap: 4px; }
.line { display: flex; align-items: center; gap: 6px; white-space: nowrap; overflow: hidden; }
.label { font-weight: 600; color: var(--fg-dim); width: 18px; }
.line > :not(.bars) { flex: none; }
.bars { flex: 0 1 70px; min-width: 10px; display: flex; flex-direction: column; gap: 2px; }
.track { display: block; height: 4px; border-radius: 2px; background: var(--bg-hover); overflow: hidden; }
.fill { display: block; height: 100%; transition: width .3s; }
.use .fill { background: var(--c-done); }
.bars.mid .use .fill { background: var(--c-await); }
.bars.high .use .fill { background: var(--c-error); }
.time .fill { background: var(--fg-dim); opacity: .6; }
.pct { font-variant-numeric: tabular-nums; font-weight: 600; }
.dim { color: var(--fg-dim); }
.rate.fast { color: var(--c-await); }
.rate.very-fast { color: var(--c-error); }
</style>
