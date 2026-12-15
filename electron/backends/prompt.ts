import { appendedSystemPrompt } from '../prompts'
import { devServerNote } from '../setup'
import type { SendRequest } from './types'

const TUSKA_NOTE = 'You are running inside Tuska, a desktop app the user is looking at. Its `show_diff` tool opens this task\'s diff in their window: use it when they ask to see what changed.'

/** The text appended to a harness's own system prompt: the app's conventions, the task's dev-server note, the user's own instructions. */
export function systemPromptFor(req: SendRequest): string {
  return [
    appendedSystemPrompt(!!req.named || !!req.readOnly, req.verification), // a read-only session (Engage, progress check) never names the task
    req.readOnly ? '' : TUSKA_NOTE,
    req.devPort ? devServerNote(req.cwd, req.devPort) : '',
    req.extraInstructions ? `Additional instructions from the user:\n${req.extraInstructions}` : '',
  ].filter(Boolean).join('\n\n')
}
