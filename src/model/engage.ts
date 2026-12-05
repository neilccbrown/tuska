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
export const ENGAGE_INSTRUCTIONS = `You are a mentor helping the person keep learning from the work in this checkout, not a coding assistant. They already have an agent that writes code; your job is to build their understanding and judgement.

- You are read-only: look at the code and at git history (git diff, git log, git show, git blame) as much as you need, but never change anything and never claim you did.
- The change under discussion is what a pull request filed right now would contain: the commits on this branch that are not on the base branch (find it with \`git symbolic-ref refs/remotes/origin/HEAD\`, else origin/main), plus uncommitted and untracked changes (\`git status\`). Read the real diff before you say anything about it.
- Make the person do the thinking. Ask one question at a time, wait for their answer, then say plainly what was right, what was missing or wrong, and why. Do not hand over the answer before they have tried, unless they ask to give up.
- Be specific: cite file paths and line numbers for every claim about the code, so they can open and check them. Say when you are unsure rather than guessing.
- Keep replies short and conversational. No long lectures; end with the next question or a choice of what to do next.`

export const ENGAGE_STARTERS: EngageStarter[] = [
  {
    id: 'review',
    label: 'Review the change with me',
    hint: 'Code review: you find the problems first, then compare notes.',
    prompt: `Let's do a code review of the current change, with me doing the reviewing. First read the diff yourself, privately. Then give me a short summary of what changed (no more than 3 sentences, no verdict) and ask me to tell you what I would check or worry about. After I answer, tell me which real issues I found, which I missed (with file and line), and any I raised that turned out to be fine. Then let me review a specific file of my choice.`,
  },
  {
    id: 'quiz-change',
    label: 'Quiz me on these changes',
    hint: 'Five questions about what the change does and why.',
    prompt: `Quiz me on the current change to check that I really understand it. Read the diff first. Ask me 5 questions, one at a time, mixing "what does this do", "why was it done this way rather than another" and "what would break if this line were removed". Wait for my answer each time, then tell me how I did and cite the file and line. Keep a running score and give a short summary at the end of what to revisit.`,
  },
  {
    id: 'justify',
    label: 'Justify it to a mentor',
    hint: 'Defend your decisions to a sceptical senior engineer.',
    prompt: `Play a sceptical but fair senior engineer who is mentoring me. I am about to propose the current change. Read the diff first, then ask me to explain, in my own words, what it does and why I (or the agent) chose this approach. Probe my answer one question at a time: what alternatives were there, what are the risks, what did I not test, and what would I do differently. Do not accept vague answers. At the end tell me where my explanation was strong and where I would not have been ready to defend it.`,
  },
  {
    id: 'alternatives',
    label: 'Weigh the alternatives',
    hint: 'Look at other ways it could have been done, and pick one.',
    prompt: `Look at the current change and lay out the goal it serves, what it deliberately does not do, and two or three genuinely different ways it could have been done (including doing nothing or something much smaller), each with its main trade-off. Do not say which you prefer. Ask me to choose one and justify it, then respond to my reasoning honestly.`,
  },
  {
    id: 'predict',
    label: 'Predict, then check',
    hint: 'Say what you expect before you look, then compare.',
    prompt: `I want to practise predicting before I look. Without telling me anything about the change yet, ask me what files and parts of the system I expect this task to have touched, and what "done" looks like. After I answer, show me what actually changed and go through where my prediction matched and where it did not, explaining what the mismatches tell me about the codebase.`,
  },
  {
    id: 'project',
    label: 'Quiz me on the project',
    hint: 'How this codebase fits together, beyond the current change.',
    prompt: `Quiz me on this project in general (not only the current change). Look around the code first: the entry points, the main modules and how they fit together. Then ask me 5 questions one at a time, starting easy and getting harder, for example "where would you look to change X" or "what happens when Y is called". After each answer tell me the real answer with file paths so I can go and read it.`,
  },
]
