import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexBackend, codexArgs, modelsFromAppServer } from '../../electron/backends/codex'
import { CopilotBackend, type CopilotSdk } from '../../electron/backends/copilot'
import { modelsFromPi, PiBackend } from '../../electron/backends/pi'
import { validateSend } from '../../electron/agent'
import { aiDefaults, aiFor, aiForTask, defaultEffortLabel, defaultModelLabel, claudeDefaultModel, setAiOverride, setDefaultAi, type AiOverrideSettings } from '../../src/model/settings'
import { agentModels, effortChoices, modelChoices } from '../../src/model/agentModels'
import { scriptBin } from '../scriptBin'

vi.mock('../../src/platform', () => ({ platform: {} }))

const env = { ...process.env }
beforeEach(() => {
  aiDefaults.value = { model: 'sonnet', effort: 'low' }
  claudeDefaultModel.value = ''
  for (const h of ['codex', 'copilot', 'pi'] as const) delete agentModels[h]
})
afterEach(() => { process.env = { ...env } })

describe('each agent has its own model and effort', () => {
  it('keeps one agent\'s default away from the others', () => {
    setDefaultAi('codex', 'model', 'gpt-x')
    setDefaultAi('codex', 'effort', 'ultra')
    expect(aiFor({}, 'codex')).toEqual({ model: 'gpt-x', effort: 'ultra' })
    expect(aiFor({}, 'copilot')).toEqual({ model: '', effort: '' })
    expect(aiFor({})).toEqual({ model: 'sonnet', effort: 'low' })
    setDefaultAi('claude', 'model', 'opus')
    expect(aiFor({}, 'codex').model).toBe('gpt-x')
  })

  it('overrides per project and agent, and leaves nothing behind when removed', () => {
    const project: { ai?: AiOverrideSettings } = {}
    setDefaultAi('pi', 'effort', 'high')
    setAiOverride(project, 'pi', 'model', 'fake/plain')
    expect(aiFor(project, 'pi')).toEqual({ model: 'fake/plain', effort: 'high' })
    expect(aiFor(project)).toEqual({ model: 'sonnet', effort: 'low' })
    setAiOverride(project, 'claude', 'effort', 'max')
    setAiOverride(project, 'pi', 'model', undefined)
    expect(project.ai).toEqual({ effort: 'max' })
    setAiOverride(project, 'claude', 'effort', undefined)
    expect(project.ai).toBeUndefined()
  })

  it('never hands a Claude alias, or a value that is not a plain name, to another agent', () => {
    expect(aiForTask({ harness: 'codex', model: 'opus', effort: '--x' })).toEqual({ model: '', effort: '' })
    expect(aiForTask({ harness: 'copilot', model: 'claude-sonnet-5.5', effort: 'high' })).toEqual({ model: 'claude-sonnet-5.5', effort: 'high' })
  })

  it('only claims to know what "Default" means for Claude', () => {
    claudeDefaultModel.value = 'claude-opus-5-5'
    expect(defaultModelLabel('codex')).toBe('Default')
    expect(defaultEffortLabel('pi')).toBe('Default')
  })
})

describe('the choices on offer', () => {
  it('follows the chosen model, else the default one, else all of them', () => {
    agentModels.codex = [{ id: 'a', efforts: ['low'], isDefault: true }, { id: 'b', efforts: ['high'] }]
    agentModels.pi = [{ id: 'p/a', efforts: ['low'] }, { id: 'p/b', efforts: ['low', 'max'] }, { id: 'p/c', efforts: [] }]
    expect(effortChoices('codex', 'b')).toEqual(['high'])
    expect(effortChoices('codex', '')).toEqual(['low'])
    expect(effortChoices('pi', '')).toEqual(['low', 'max'])
    expect(effortChoices('pi', 'p/c')).toEqual([])
  })

  it('keeps a saved value that is no longer offered, and offers nothing for an agent with no models', () => {
    agentModels.copilot = []
    expect(modelChoices('copilot')).toEqual([])
    expect(effortChoices('copilot', '')).toEqual([])
    expect(modelChoices('copilot', 'gone')).toEqual(['gone'])
  })
})

describe('asking the agents', () => {
  it('reads Codex\'s list without its hidden models', async () => {
    process.env.CODEX_BIN = scriptBin(path.resolve('tests/fixtures/fake-codex.mjs'))
    expect(await new CodexBackend().listModels()).toEqual([{ id: 'fake-big', efforts: ['low', 'high', 'ultra'], isDefault: true }, { id: 'fake-small', efforts: ['minimal', 'low'] }])
    expect(modelsFromAppServer(undefined)).toEqual([])
    process.env.CODEX_BIN = path.resolve('tests/fixtures/no-such-codex')
    expect(await new CodexBackend().listModels()).toEqual([])
  })

  it('reads pi\'s list, with only the levels each model has', async () => {
    process.env.PI_BIN = scriptBin(path.resolve('tests/fixtures/fake-pi.mjs'))
    expect(await new PiBackend().listModels()).toEqual([{ id: 'fake/fake-model', efforts: ['off', 'low', 'medium', 'high', 'max'] }, { id: 'fake/plain', efforts: [] }])
    process.env.PI_FAKE_MODE = 'no-models'
    process.env.TUSKA_ENV_PASSTHROUGH = 'PI_FAKE_*'
    expect(await new PiBackend().listModels()).toEqual([])
    expect(modelsFromPi({})).toEqual([])
    process.env.PI_BIN = path.resolve('tests/fixtures/no-such-pi')
    expect(await new PiBackend().listModels()).toEqual([])
  })

  const copilot = (models: unknown[], signedIn = true) => new CopilotBackend(async () => ({
    CopilotClient: class {
      async start() {}
      async stop() {}
      async getAuthStatus() { return { isAuthenticated: signedIn } }
      async listModels() { return models }
    },
    RuntimeConnection: { forSpawnedStdio: () => ({}) },
  }) as unknown as CopilotSdk, () => '/usr/bin/copilot')

  it('reads Copilot\'s list, leaving out "auto" and disabled models', async () => {
    const models = [{ id: 'auto' }, { id: 'a', supportedReasoningEfforts: ['low'] }, { id: 'b' }, { id: 'c', policy: { state: 'disabled' } }]
    expect(await copilot(models).listModels()).toEqual([{ id: 'a', efforts: ['low'] }, { id: 'b', efforts: [] }])
    expect(await copilot(models, false).listModels()).toEqual([])
  })
})

describe('what is sent', () => {
  const req = { taskId: 't', cwd: process.cwd(), sessionId: '00000000-0000-4000-8000-000000000000', prompt: 'hi' }

  it('passes Codex the effort, on a new and a resumed conversation', () => {
    for (const resume of [false, true]) expect(codexArgs({ ...req, resume, effort: 'xhigh' })).toContain('model_reasoning_effort="xhigh"')
    expect(codexArgs({ ...req, resume: false }).join(' ')).not.toContain('model_reasoning_effort')
  })

  it('accepts another agent\'s own effort levels and model names, but keeps Claude to its own', () => {
    const root = path.dirname(process.cwd())
    expect(validateSend(root, { ...req, harness: 'pi', model: 'openrouter/meta/llama:free', effort: 'minimal' }).req).toMatchObject({ model: 'openrouter/meta/llama:free', effort: 'minimal' })
    expect(() => validateSend(root, { ...req, effort: 'minimal' })).toThrow('Invalid effort level')
    expect(() => validateSend(root, { ...req, harness: 'codex', effort: 'x" y' })).toThrow('Invalid effort level')
    expect(() => validateSend(root, { ...req, harness: 'codex', model: '--yolo' })).toThrow('Invalid model')
  })
})
