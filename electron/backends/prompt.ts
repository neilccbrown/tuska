import { APPENDED_SYSTEM_PROMPT } from '../prompts'
import { devServerNote } from '../setup'
import type { SendRequest } from './types'

/** The text appended to a harness's own system prompt: the app's conventions, the task's dev-server note, the user's own instructions. */
export function systemPromptFor(req: SendRequest): string {
  return [
    APPENDED_SYSTEM_PROMPT,
    req.devPort ? devServerNote(req.cwd, req.devPort) : '',
    req.extraInstructions ? `Additional instructions from the user:\n${req.extraInstructions}` : '',
  ].filter(Boolean).join('\n\n')
}
