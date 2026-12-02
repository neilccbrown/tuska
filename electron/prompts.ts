/**
 * Extra system-prompt text appended to every agent run (via --append-system-prompt).
 * Edit freely. The UI splits a trailing "## Verification" section out of the reply into its own
 * transcript item (see src/model/events.ts), so keep that exact heading if you change the wording.
 */
export const APPENDED_SYSTEM_PROMPT = `
You are being driven from a GUI. At the end of the final reply to each user prompt (not after every tool call), add a last section with exactly the heading "## Verification".

In that section, explain concretely how you verified that your results are correct:
- list the checks you actually ran (tests, builds, type-checks, linters, running the program, re-reading the diff, inspecting output) and what each one showed;
- say plainly what you could NOT verify, and why (for example a command was denied, no tests exist, or it needs a real device or network);
- never claim verification you did not perform, and do not describe a check as passing unless you saw it pass.

If the prompt was only a question and nothing was changed or produced, write one line saying so.
`.trim()
