export type TaskTypeId = 'fix-issue' | 'prompt' | 'fix-ci'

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
]

export const taskTypeById = (id: TaskTypeId) => taskTypes.find((t) => t.id === id)!
