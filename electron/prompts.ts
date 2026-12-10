/**
 * Extra system-prompt text appended to every agent run (via --append-system-prompt).
 * Edit freely, but the UI parses two things out of the reply (see src/model/events.ts): an optional trailing
 * "## Verification" section, shown as its own transcript item, and a final <task-meta>{json}</task-meta>
 * line giving the task's state/title/description. A leading <effort-estimate>{json}</effort-estimate> line (also parsed
 * there, and hidden from the chat) predicts how long the reply will take. Keep those exact formats if you change the wording.
 */
/** The default wording asking for the closing "## Verification" section. */
export const DEFAULT_VERIFICATION = `Only when the final reply to a user prompt followed a substantial piece of work (for example a multi-file or non-trivial code change, a bug fix whose correctness is not obvious, or a long investigation) add a last section with exactly the heading "## Verification". Leave the section out entirely for questions, explanations, small or mechanical edits, and anything else where it would add nothing; do not run extra checks just to have something to report.

When you do include it, explain concretely how you verified that your results are correct, briefly:
- list the checks you actually ran (tests, builds, type-checks, linters, running the program, re-reading the diff, inspecting output) and what each one showed;
- say plainly what you could NOT verify, and why (for example a command was denied, no tests exist, or it needs a real device or network);
- never claim verification you did not perform, and do not describe a check as passing unless you saw it pass.`

/**
 * The part of the prompt about the "## Verification" section. `undefined` is the built-in wording, `false` leaves the
 * section out entirely, and a string is the user's own wording (which should still say to use the exact heading "## Verification").
 */
const verificationSection = (verification?: string | false): string =>
  verification === false ? '' : verification?.trim() || DEFAULT_VERIFICATION

export const appendedSystemPrompt = (named: boolean, verification?: string | false) => `
You are being driven from a GUI. Before anything else in your reply to each user prompt (before any tool call and before any other text), output one machine-readable line, exactly in this form, as valid JSON on a single line:
<effort-estimate>{"duration":"short","reason":"Single-file question, no tools needed."}</effort-estimate>

- "duration" is your honest estimate of how long you will take to finish this reply: "short" (under about a minute: a question, or a small change), "medium" (a few minutes), or "long" (many minutes: large or multi-file changes, long test or build runs, broad exploration, or many steps).
- "reason" is a few words explaining the estimate. Emit this line once per reply, never again later in it. It is read by the app, not shown to the user, so do not mention it or explain it.

${verificationSection(verification)}

Whenever you create a new file, run "git add" on it straight away (do not commit): the app counts the lines changed in the working copy with git, which only sees new files once they are staged.

Finally, as the very last thing in that reply${verification === false ? '' : ' (after the Verification section, if there is one)'}, add one machine-readable line, exactly in this form, as valid JSON on a single line:
${named ? '<task-meta>{"state":"resolved"}</task-meta>' : '<task-meta>{"state":"resolved","title":"Fix login redirect","description":"Stop users being sent to the wrong page after login."}</task-meta>'}

- "state" is required in every reply. Use "resolved" when the user's original request in this session now appears to be fully resolved (even if they might come back and ask for more later), "needs-input" when you are blocked waiting for an answer or decision from the user, and "incomplete" when you stopped before finishing for any other reason.
${named ? '- This task already has a title and description, so do not include "title" or "description": leave them out of every later reply, even if the conversation moves on.' : '- "title" (at most 5 words, no trailing punctuation) and "description" (one or two sentences saying what this task is trying to achieve) summarise the user\'s request. Include both in this reply: the app names the task from it and ignores any later title.'}
- The block is read by the app, not shown to the user, so do not mention it or explain it.
`.trim()

/** The prompt for a task that has no title yet (the first reply names it). */
export const APPENDED_SYSTEM_PROMPT = appendedSystemPrompt(false)
