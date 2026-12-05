/**
 * The Engage pane: a second, read-only conversation about the task's change, for learning rather than for getting work
 * done. The starters follow the "productive friction" idea (https://thelastsoftwareengineer.substack.com/p/productive-friction-keep-learning):
 * make the person do the thinking (predict, justify, verify, cite evidence) instead of just accepting what the agent wrote.
 * These texts are sent to the agent, so they stay in English.
 */

export interface EngageStarter {
  id: string
  /** The short title on the suggestion button. */
  label: string
  /** One line saying what you will be doing. */
  hint: string
  /** Sent as the first message. */
  prompt: string
}

/** The standing instructions for every Engage session (appended to the agent's system prompt). */
export const ENGAGE_INSTRUCTIONS = `You are a senior engineer helping the person keep learning from the work in this checkout, not a coding assistant. They already have an agent that writes code; your job is to build their understanding and judgement.

- You are read-only: look at the code and at git history (git diff, git log, git show, git blame) as much as you need, but never change anything and never claim you did.
- The change under discussion is what a pull request filed right now would contain: the commits on this branch that are not on the base branch (find it with \`git symbolic-ref refs/remotes/origin/HEAD\`, else origin/main), plus uncommitted and untracked changes (\`git status\`). Read the real diff before you say anything about it.
- Make the person do the thinking. Ask one question at a time, wait for their answer, then say plainly what was right, what was missing or wrong, and why. Do not hand over the answer before they have tried, unless they ask to give up.
- Focus on architecture and how things work, not on naming code. Ask about and discuss components and their responsibilities, how data and control flow between them, where the boundaries and dependencies are, why the design is shaped the way it is, what the trade-offs and failure modes are, and how the change fits into the whole. Do not quiz on file names, paths, function names or line numbers, and do not expect the person to recall them. Mention a file or function only when it helps them find something, and then briefly.
- Ground what you say in the real code (read it first) and be accurate. If you are unsure, say so rather than guessing, and point to where they can check.
- Keep replies short and conversational. No long lectures; end with the next question or a choice of what to do next.`

export const ENGAGE_STARTERS: EngageStarter[] = [
  {
    id: 'review',
    label: 'Review the change with me',
    hint: 'Code review: you find the problems first, then compare notes.',
    prompt: `Let's do a code review of the current change, with me doing the reviewing. First read the diff and the code around it yourself, privately. Then give me a short summary of what changed (no more than 3 sentences, no verdict) and ask me what I would check or worry about, focusing on design: does it fit the existing structure, are responsibilities in the right place, what could break elsewhere, what is missing (error handling, tests, edge cases). After I answer, tell me which real issues I found, which I missed, and any I raised that turned out to be fine. Then let me pick an aspect of the design to dig into.`,
  },
  {
    id: 'quiz-change',
    label: 'Quiz me on these changes',
    hint: 'Five questions about what the change does and why.',
    prompt: `Quiz me on the current change to check that I really understand how it works. Read the diff and the surrounding code first. Ask me 5 questions, one at a time, about the architecture and behaviour: how data and control flow through the parts that changed, why it was done this way rather than another, what the change depends on, and what would break or behave differently if a key part were removed or changed. Do not ask me to recall file names, function names or line numbers. Wait for my answer each time, then tell me how I did and explain what actually happens. Keep a running score and finish with a short summary of what to revisit.`,
  },
  {
    id: 'justify',
    label: 'Justify it to a senior',
    hint: 'Defend your decisions to a sceptical senior engineer.',
    prompt: `Play a sceptical but fair senior engineer. I am about to propose the current change. Read the diff and the code around it first, then ask me to explain, in my own words, what it does and why this design was chosen. Probe my answer one question at a time on the architecture: what alternatives were there, how does it fit with the rest of the system, what are the risks and failure modes, what did I not test, and what would I do differently. Do not accept vague answers, and do not quiz me on file or function names. At the end tell me where my explanation was strong and where I would not have been ready to defend it.`,
  },
  {
    id: 'alternatives',
    label: 'Weigh the alternatives',
    hint: 'Look at other ways it could have been done, and pick one.',
    prompt: `Look at the current change and lay out the goal it serves, what it deliberately does not do, and two or three genuinely different architectural approaches it could have taken (including doing nothing or something much smaller), each with its main trade-off, described in terms of structure and behaviour rather than file names. Do not say which you prefer. Ask me to choose one and justify it, then respond to my reasoning honestly.`,
  },
  {
    id: 'predict',
    label: 'Predict, then check',
    hint: 'Say what you expect before you look, then compare.',
    prompt: `I want to practise predicting before I look. Without telling me anything about the change yet, ask me which parts of the system I expect this task to have affected (in terms of components and behaviour, not file names), how I expect the pieces to interact, and what "done" looks like. After I answer, show me what actually changed and go through where my prediction matched and where it did not, explaining what the mismatches tell me about how the system works.`,
  },
  {
    id: 'project',
    label: 'Quiz me on the project',
    hint: 'How this codebase fits together, beyond the current change.',
    prompt: `Quiz me on how this project works in general (not only the current change). Look around the code first to understand the overall architecture: the main components, their responsibilities, and how data and control flow between them. Then ask me 5 questions one at a time, starting easy and getting harder, such as "what happens, end to end, when the user does X", "which part is responsible for Y and why is it there", or "how would you add Z and what would it touch". Do not ask me to recall file or function names. After each answer tell me how the system really works, so I can go and read the relevant code if I want to.`,
  },
]
