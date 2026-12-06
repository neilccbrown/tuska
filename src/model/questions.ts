/** The agent's AskUserQuestion tool: multiple-choice questions put to the user. Input comes from the agent, so it is read defensively. */
export const QUESTION_TOOL = 'AskUserQuestion'

export interface QuestionOption { label: string; description?: string }
export interface Question { question: string; header?: string; multiSelect: boolean; options: QuestionOption[] }

export function parseQuestions(input: Record<string, unknown>): Question[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const out: Question[] = []
  for (const q of raw) {
    if (!q || typeof q !== 'object' || typeof (q as Question).question !== 'string') continue
    const o = q as Record<string, unknown>
    const options = (Array.isArray(o.options) ? o.options : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as QuestionOption).label === 'string')
      .map((x) => ({ label: String(x.label), description: typeof x.description === 'string' ? x.description : undefined }))
    out.push({ question: String(o.question), header: typeof o.header === 'string' ? o.header : undefined, multiSelect: o.multiSelect === true, options })
  }
  return out
}

/** One user selection per question: chosen option labels, plus free text for "Other". */
export interface Choice { picked: string[]; other: string }

/** The answer sent back for a question: chosen labels (and any "Other" text) joined with ", "; empty if nothing is chosen. */
export function answerText(c: Choice): string {
  return [...c.picked, c.other.trim()].filter(Boolean).join(', ')
}

/** Maps each question's text to its answer, or undefined while any question is still unanswered. */
export function buildAnswers(questions: Question[], choices: Choice[]): Record<string, string> | undefined {
  const answers: Record<string, string> = {}
  for (const [i, q] of questions.entries()) {
    const a = answerText(choices[i] ?? { picked: [], other: '' })
    if (!a) return undefined
    answers[q.question] = a
  }
  return questions.length ? answers : undefined
}
