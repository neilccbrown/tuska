import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick } from 'vue'
import { aiDefaults, engagePrompts, prompts, theme } from '../../src/model/settings'
import { snapshotSettings } from '../../src/model/settingsSnapshot'
import { telemetryEnabled } from '../../src/model/telemetry'
import type { Project } from '../../src/model/types'

// The store picks its platform from `window` as it loads.
vi.hoisted(() => { vi.stubGlobal('window', { electronAPI: { onCloneProgress: () => () => {}, onAgentEvent: () => () => {} } }) })

beforeEach(() => { theme.value = 'light'; aiDefaults.value = { model: '', effort: '' }; prompts.value = { upload: 'up', instructions: '' }; engagePrompts.value = {} })

const project = (over: Partial<Project> = {}): Project => ({ id: 'p', name: 'p', gitUrl: 'https://x/y.git', tasks: [], ...over })

describe('global settings', () => {
  it('is unchanged until something differs, and again once it is put back by hand', async () => {
    const s = snapshotSettings()
    const changed = computed(() => s.changed())
    expect(changed.value).toBe(false)
    theme.value = 'dark'
    await nextTick()
    expect(changed.value).toBe(true)
    theme.value = 'light'
    expect(changed.value).toBe(false)
  })
  it('reverts values, including fields edited inside objects, more than once', () => {
    const telemetry = telemetryEnabled.value
    const s = snapshotSettings()
    for (let i = 0; i < 2; i++) {
      theme.value = 'dark'
      aiDefaults.value.model = 'opus'
      prompts.value.upload = 'other'
      telemetryEnabled.value = !telemetry
      s.revert()
      expect([theme.value, aiDefaults.value.model, prompts.value.upload, telemetryEnabled.value]).toEqual(['light', '', 'up', telemetry])
      expect(s.changed()).toBe(false)
    }
  })
  it('treats a blank Engage prompt like an absent one', () => {
    const s = snapshotSettings()
    engagePrompts.value.instructions = 'x'
    expect(s.changed()).toBe(true)
    engagePrompts.value.instructions = ''
    expect(s.changed()).toBe(false)
  })
})

describe('project settings', () => {
  it('reverts overrides that were added, removed or edited', () => {
    const p = project({ ai: { model: 'opus' }, prompts: { upload: 'mine' }, devCommand: '' })
    const s = snapshotSettings(p)
    p.ai = undefined
    p.prompts!.upload = 'theirs'
    p.harness = 'codex'
    p.tools = { terminalCommand: 't' }
    p.devCommand = 'npm run dev'
    p.doneWhen = undefined
    expect(s.changed()).toBe(true)
    s.revert()
    expect(p).toMatchObject({ ai: { model: 'opus' }, prompts: { upload: 'mine' }, devCommand: '' })
    expect(p.harness).toBeUndefined()
    expect(p.tools).toBeUndefined()
    expect(s.changed()).toBe(false)
  })
  it('ignores key order and a blank dev command replacing none', () => {
    const p = project({ ai: { model: 'opus', effort: 'low' }, devCommand: '' })
    const s = snapshotSettings(p)
    p.ai = { effort: 'low', model: 'opus' }
    p.devCommand = undefined
    expect(s.changed()).toBe(false)
  })
  it('reports a changed origin but leaves putting it back to the caller', () => {
    const p = project()
    const s = snapshotSettings(p)
    p.gitUrl = 'https://x/z.git'
    expect(s.changed()).toBe(true)
    s.revert()
    expect(p.gitUrl).toBe('https://x/z.git')
    expect(s.gitUrl).toBe('https://x/y.git')
  })
})
