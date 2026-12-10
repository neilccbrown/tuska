export type TaskTypeId = 'fix-issue' | 'prompt' | 'fix-ci' | 'review-pr'

/**
 * What the agent is asked to do when reviewing a pull request. It is sent to the agent, so it stays in English; the user
 * can reword it in Settings > Prompts. The pull request itself is named above it in the prompt box.
 */
export const DEFAULT_REVIEW_PROMPT = `Review this pull request, read-only: do not change any files, and do not post anything to the forge (no comments, reviews or approvals); I will decide what to file myself.

Start from the description and discussion (GitHub: \`gh pr view <number> --comments\`; GitLab: \`glab mr view <number> --comments\`), then read the whole diff (\`gh pr diff <number>\` or \`glab mr diff <number>\`) and the code around it, not just the changed lines. If the branch is needed locally, fetch it (\`git fetch origin pull/<number>/head\` on GitHub, \`git fetch origin merge-requests/<number>/head\` on GitLab) rather than switching this checkout.

Concentrate on the high-level design decisions and on what is missing, not on style or naming:
- Does the approach fit the existing structure and conventions of the project? Are responsibilities in the right place, and are the boundaries and dependencies sensible?
- Was this the right way to solve the problem? Are there simpler or more robust alternatives the author should have weighed?
- What could break elsewhere (callers, other platforms, upgrades, existing data, performance, security)?
- What are the gaps: behaviour the description promises but the diff does not deliver, missing or weak tests, unhandled errors and edge cases, missing documentation or migration steps, and anything left half-done.

Read the real code before you say anything about it, and be accurate: say plainly when you are unsure rather than guessing. Reply with a two or three sentence summary of what the pull request does, then your concerns ordered by importance (each with the file and line it refers to, why it matters, and what you would suggest), then any questions for the author. Mention only the few things that are genuinely good. Keep minor nitpicks to a short list at the end, or leave them out.`

export interface TaskType {
  id: TaskTypeId
  label: string
  description: string
  /** Text pre-filled into the prompt box when this type is chosen. */
  promptPrefix: string
}

export const taskTypes: TaskType[] = [
  {
    id: 'fix-issue',
    label: 'Fix ticket / issue',
    description: 'Work on a ticket or issue from the project’s tracker',
    promptPrefix: 'Please fix the following issue: ',
  },
  {
    id: 'prompt',
    label: 'Free text prompt',
    description: 'Describe what you want done in your own words',
    promptPrefix: '',
  },
  {
    id: 'fix-ci',
    label: 'Address CI failure',
    description: 'Investigate and fix a failing CI run',
    promptPrefix:
      'The CI build is failing. Please investigate the failure, find the root cause and fix it. Failing run or log: ',
  },
  {
    id: 'review-pr',
    label: 'Review a pull request',
    description: 'Review someone’s pull request, focusing on its design and gaps',
    promptPrefix: 'Please review the following pull request: ',
  },
]

/**
 * Added after the review prompt (and not editable in Settings, so the app can always read the answer): asks for the findings
 * in a block the app turns into comments for a draft review. The app, not the agent, files them.
 */
export const REVIEW_COMMENTS_FORMAT = `So that I can read your findings as draft comments on the pull request, end your reply with one machine-readable block, exactly in this form, as valid JSON:
<review-comments>{"summary":"Your overall assessment in a few sentences.","comments":[{"path":"src/example.ts","line":42,"side":"RIGHT","body":"What is wrong or missing here, why it matters and what you suggest."}]}</review-comments>

- Include at most 20 comments: the ones that matter most and that point at a specific line. "path" is the file's path in the repository, "line" is the line number in the new version of the file ("side": "RIGHT") or, for a removed line, in the old version ("side": "LEFT"); it must be a line shown in the diff. Anything that is not about one line belongs in "summary".
- Write each "body" as a polite, self-contained comment addressed to the author.
- I will read, edit and file these myself: do not post anything to the forge.`

export const taskTypeById = (id: TaskTypeId) => taskTypes.find((t) => t.id === id)!
