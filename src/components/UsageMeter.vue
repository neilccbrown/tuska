<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { locale, t } from '../i18n'
import { usage } from '../model/store'
import { burnRate, dayRate, formatDuration, formatMoney, formatUsd, paceLevel, SEVEN_DAYS_S, windowExpired, windowLabel, windowProgress, type Allowance, type HarnessKey, type UsageWindow } from '../model/usage'

/** False when Claude Code is not installed: its block would only ever say "no reading yet". */
withDefaults(defineProps<{ showClaude?: boolean }>(), { showClaude: true })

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
/** A short window's reset is given both ways: how long from now, and the time of day. */
const resetsInAt = (resetsAt: number) => t('usage.resetsInAt', {
  time: formatDuration(resetsAt * 1000 - now.value),
  when: new Date(resetsAt * 1000).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' }),
})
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
  return usedTitle(pct(five.value.utilization), elapsed.value, resetsInAt(five.value.resetsAt))
})
const weekTitle = computed(() => {
  if (!seven.value) return ''
  if (sevenExpired.value) return 'That 7-day window has since reset; a new reading arrives with the next prompt.'
  return usedTitle(pct(seven.value.utilization), weekElapsed.value, weeklyReset.value ? t('usage.resetsAt', { when: weeklyReset.value }) : undefined)
})

// ---- Credits (Claude), and the other harnesses' allowances ----

/** A credit plan has no 5-hour or 7-day windows: all there is to show is what was spent, and whether extra usage is billing. */
const claudeAllowance = computed(() => usage.value.allowances?.claude)
const spend = computed(() => usage.value.spendUsd)
const showCredits = computed(() => !five.value && !seven.value && (!!spend.value || !!claudeAllowance.value?.overage))
const overage = computed(() => !!claudeAllowance.value?.overage)
const creditsTitle = computed(() =>
  t('usage.creditsTitle') + (overage.value ? `\n${t('usage.overage')}` : ''))

// Claude's one-model weekly limits, drawn like the other harnesses' rows.
const modelRows = computed(() => rowsFor({ at: 0, windows: (usage.value.modelWeeks ?? []).map((m) => ({ label: m.model, utilization: m.utilization, resetsAt: m.resetsAt, minutes: SEVEN_DAYS_S / 60 })) }, 'model'))

// Claude's usage credits: what this month's spend is of the limit, if one is set.
const extra = computed(() => usage.value.extraUsage)
const extraRow = computed(() => {
  const e = extra.value
  if (!e) return undefined
  const used = formatMoney(e.used, e.currency)
  if (e.limit === undefined) return { text: `${used} ${t('usage.spent')}`, title: t('usage.extraTitle', { used }), pct: undefined, level: 'ok' }
  const limit = formatMoney(e.limit, e.currency)
  const share = e.limit > 0 ? Math.min(100, Math.round((e.used / e.limit) * 100)) : 100
  return { text: `${used}/${limit}`, title: t('usage.extraLimitTitle', { used, limit }), pct: share, level: share >= 90 ? 'high' : share >= 75 ? 'mid' : 'ok' }
})

interface Row { key: string; label: string; pct: number; elapsed?: number; level: string; title: string; reset?: string }
interface Block { id: HarnessKey; name: string; rows: Row[]; credits?: string; plan?: string }

function rowsFor(a: Allowance, id: string): Row[] {
  return a.windows.map((w, i) => {
    const expired = w.resetsAt !== undefined && now.value / 1000 >= w.resetsAt
    const used = expired ? 0 : Math.round(w.utilization * 100)
    const el = w.minutes && w.resetsAt !== undefined && !expired ? Math.round(windowProgress({ utilization: 0, resetsAt: w.resetsAt, at: 0 }, now.value, w.minutes * 60) * 100) : undefined
    const diff = el === undefined ? (used >= 90 ? 4 : 0) : used - el
    const reset = w.resetsAt === undefined || expired ? undefined
      : w.minutes === 300 ? resetsInAt(w.resetsAt)
      : t('usage.resetsIn', { time: formatDuration(w.resetsAt * 1000 - now.value) })
    const label = w.label ?? (w.minutes ? windowLabel(w.minutes) : '')
    return {
      key: `${id}${i}`, label, pct: used, elapsed: el, level: diff > 3 ? 'high' : diff >= -3 && used > 0 ? 'mid' : 'ok',
      title: expired ? t('usage.windowReset') : `${t('usage.used', { used })}${el === undefined ? '' : ' ' + t('usage.elapsed', { elapsed: el })}` + (reset ? `\n${reset}` : ''),
      reset,
    }
  })
}
const NAMES: Record<HarnessKey, string> = { claude: 'Claude', codex: 'CODEX', copilot: 'COPILOT' }
const blocks = computed<Block[]>(() => {
  const out: Block[] = []
  for (const id of ['codex', 'copilot'] as const) {
    const a = usage.value.allowances?.[id]
    if (!a || (!a.windows.length && !a.credits)) continue
    const c = a.credits
    out.push({
      id, name: NAMES[id], rows: rowsFor(a, id), plan: a.plan,
      credits: c ? (c.unlimited ? t('usage.creditsUnlimited') : c.balance !== undefined ? t('usage.creditsBalance', { amount: formatUsd(c.balance) }) : undefined) : undefined,
    })
  }
  return out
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
  <div v-if="showClaude" class="usage">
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
      <span v-else-if="showCredits" class="credits" :title="creditsTitle">{{ t('usage.credits') }} · {{ formatUsd(spend ?? 0) }} {{ t('usage.spent') }}<template v-if="overage"> · {{ t('usage.extra') }}</template></span>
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
    <div v-for="r in modelRows" :key="r.key" class="line model">
      <span class="label" :class="{ wide: r.label.length > 3 }" :title="r.title">{{ r.label }}</span>
      <span class="bars" :class="r.level" :title="r.title" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="r.pct" :aria-label="r.label">
        <span class="track use"><span class="fill" :style="{ width: r.pct + '%' }" /></span>
        <span v-if="r.elapsed !== undefined" class="track time"><span class="fill" :style="{ width: r.elapsed + '%' }" /></span>
      </span>
      <span class="pct" :title="r.title">{{ r.pct }}{{ r.elapsed !== undefined ? '/' + r.elapsed : '' }}%</span>
    </div>
    <div v-if="extraRow" class="line extra">
      <span class="label" :title="extraRow.title">{{ extra?.currency === 'USD' ? '$' : '¤' }}</span>
      <span v-if="extraRow.pct !== undefined" class="bars" :class="extraRow.level" :title="extraRow.title" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="extraRow.pct" :aria-label="t('usage.extraCredits')">
        <span class="track use"><span class="fill" :style="{ width: extraRow.pct + '%' }" /></span>
      </span>
      <span class="pct" :title="extraRow.title">{{ extraRow.text }}</span>
    </div>
    </div>
  </div>
  <div v-for="b in blocks" :key="b.id" class="usage" :data-harness="b.id">
    <span class="brand" aria-hidden="true">{{ b.name }}</span>
    <div class="body">
      <div v-for="r in b.rows" :key="r.key" class="line">
        <span class="label" :class="{ wide: r.label.length > 3 }" :title="r.title">{{ r.label }}</span>
        <span class="bars" :class="r.level" :title="r.title" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="r.pct" :aria-label="r.label">
          <span class="track use"><span class="fill" :style="{ width: r.pct + '%' }" /></span>
          <span v-if="r.elapsed !== undefined" class="track time"><span class="fill" :style="{ width: r.elapsed + '%' }" /></span>
        </span>
        <span class="pct" :title="r.title">{{ r.pct }}{{ r.elapsed !== undefined ? '/' + r.elapsed : '' }}%</span>
      </div>
      <div v-if="b.credits" class="line"><span class="credits">{{ b.credits }}</span></div>
    </div>
  </div>
</template>

<style scoped>
.usage { padding: 0 10px 0 0; border-bottom: 1px solid var(--border); font-size: 0.923rem; display: flex; flex-direction: row; align-items: stretch; gap: 8px; }
.brand { flex: none; display: flex; align-items: center; justify-content: center; writing-mode: vertical-rl; transform: rotate(180deg); padding: 0 3px; font-size: 0.63rem; font-weight: 700; letter-spacing: 0.15em; color: var(--fg-dim); background: none; user-select: none; }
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
.credits { font-variant-numeric: tabular-nums; font-weight: 600; }
.label.wide { width: 6.5em; overflow: hidden; text-overflow: ellipsis; }
.rate.fast { color: var(--c-await-text); }
.rate.very-fast { color: var(--c-error); }
</style>
