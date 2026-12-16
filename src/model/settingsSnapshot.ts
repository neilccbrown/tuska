// Settings are saved as they are edited, so undoing them means remembering what they were when the dialog opened.
import type { Ref } from 'vue'
import { locale } from '../i18n'
import { aiDefaults, autoFetchMinutes, defaultHarness, engagePrompts, fastInstall, prompts, reviewPrompt, soundOnFinish, theme, tools, verification } from './settings'
import { gitTargetChanged, maintainPools, setUpstreamUrl } from './store'
import { telemetryEnabled } from './telemetry'
import type { Project } from './types'

export interface SettingsSnapshot {
  /** True while any setting differs from how it was. Reactive, so it can drive a computed. */
  changed(): boolean
  /** Puts every setting back, except a project's origin URL, which has to be re-checked against the repository. */
  revert(): void
  /** The project's origin URL when the snapshot was taken. */
  gitUrl?: string
}

const GLOBAL: Ref<unknown>[] = [theme, locale, soundOnFinish, autoFetchMinutes, fastInstall, defaultHarness, aiDefaults, prompts, engagePrompts, tools, verification, reviewPrompt, telemetryEnabled]
const PROJECT_KEYS = ['gitTarget', 'autoFetchMinutes', 'doneWhen', 'upstreamUrl', 'devCommand', 'runCommand', 'harness', 'ai', 'prompts', 'tools', 'poolSize', 'fastInstall', 'trusted'] as const

const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))

/** A comparable form of a value: key order doesn't matter, and an absent entry is the same as an undefined one. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x)) ?? ''
}

// A blank Engage prompt means the built-in one, and a blank dev command shows the same as none.
const globalValue = (r: Ref<unknown>) => canonical(r === engagePrompts ? Object.fromEntries(Object.entries(engagePrompts.value).filter(([, v]) => v !== '')) : r.value)
const projectValue = (p: Project, k: (typeof PROJECT_KEYS)[number]) => canonical(k === 'devCommand' ? p[k] || undefined : p[k])

/** Remembers the settings a dialog can edit: the global ones, or one project's. */
export function snapshotSettings(project?: Project): SettingsSnapshot {
  if (!project) {
    const saved = GLOBAL.map((r) => ({ r, value: copy(r.value), compare: globalValue(r) }))
    const differing = () => saved.filter((s) => globalValue(s.r) !== s.compare)
    return {
      changed: () => differing().length > 0,
      revert: () => { for (const s of differing()) s.r.value = copy(s.value) },
    }
  }
  const saved = PROJECT_KEYS.map((key) => ({ key, value: copy(project[key]), compare: projectValue(project, key) }))
  const differing = () => saved.filter((s) => projectValue(project, s.key) !== s.compare)
  const gitUrl = project.gitUrl
  return {
    gitUrl,
    changed: () => project.gitUrl !== gitUrl || differing().length > 0,
    revert: () => {
      for (const { key, value } of differing()) {
        if (key === 'upstreamUrl') setUpstreamUrl(project.id, (value as string | undefined) ?? '')
        else Object.assign(project, { [key]: copy(value) })
        if (key === 'gitTarget') gitTargetChanged(project)
        if (key === 'poolSize') maintainPools(project)
      }
    },
  }
}
