import { HARNESSES, type BackendCapabilities, type HarnessId } from '../../electron/agentEvents'

export const HARNESS_IDS = Object.keys(HARNESSES) as HarnessId[]

/** The coding agent a task (or a project's new tasks) uses: Claude Code unless one was chosen. */
export const harnessOf = (x: { harness?: HarnessId }): HarnessId => x.harness ?? 'claude'

export const harnessLabel = (id: HarnessId): string => HARNESSES[id].label

/** What the task's coding agent can do, so the interface shows only what applies to it. */
export const capabilitiesOf = (x: { harness?: HarnessId }): BackendCapabilities => HARNESSES[harnessOf(x)].capabilities
