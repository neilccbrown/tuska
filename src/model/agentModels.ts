import { reactive } from 'vue'
import type { AgentModel, HarnessId } from '../../electron/agentEvents'
import { platform } from '../platform'
import { EFFORT_CHOICES, MODEL_CHOICES } from './settings'

/** What each agent other than Claude last said it offers; absent until asked, empty if it offers no choice. */
export const agentModels = reactive<Partial<Record<HarnessId, AgentModel[]>>>({})
const asking = new Set<HarnessId>()

/** Asks an agent for its models, once unless `again`. Claude's are fixed, so there is nothing to ask. */
export async function loadAgentModels(agent: HarnessId, again = false): Promise<void> {
  if (agent === 'claude' || !platform.listModels || asking.has(agent) || (agentModels[agent] && !again)) return
  asking.add(agent)
  try {
    agentModels[agent] = await platform.listModels(agent)
  } catch {
    agentModels[agent] ??= []
  } finally {
    asking.delete(agent)
  }
}

/** A saved value stays in its list even if the agent no longer offers it, so the dropdown shows what will be sent. */
const including = (list: readonly string[], saved: string) => (saved && !list.includes(saved) ? [...list, saved] : [...list])

export function modelChoices(agent: HarnessId, saved = ''): string[] {
  return including(agent === 'claude' ? MODEL_CHOICES : (agentModels[agent] ?? []).map((m) => m.id), saved)
}

/** The effort levels for a model; with no model chosen, those of the agent's default model, else any of its models'. */
export function effortChoices(agent: HarnessId, model: string, saved = ''): string[] {
  if (agent === 'claude') return including(EFFORT_CHOICES, saved)
  const models = agentModels[agent] ?? []
  const one = models.find((m) => (model ? m.id === model : m.isDefault))
  return including(one ? one.efforts : [...new Set(models.flatMap((m) => m.efforts))], saved)
}
