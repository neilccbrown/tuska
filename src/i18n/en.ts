/**
 * The English catalogue. It is the source of truth: every key is defined here, and any other language may translate
 * just some of them, falling back to this text for the rest. Use `{name}` for values filled in by `t(key, { name })`.
 */
export const en = {
  'common.close': 'Close',
  'settings.title': 'Settings',
  'settings.open': 'Settings',
  'settings.tab.interface': 'Interface',
  'settings.tab.prompts': 'Prompts',
  'settings.appearance': 'Appearance',
  'settings.light': 'Light mode',
  'settings.dark': 'Dark mode',
  'settings.language': 'Language',
  'settings.language.aria': 'Language',
  'settings.prompt.upload': 'Upload button prompt',
  'settings.prompt.upload.hint': 'Sent when you press Upload.',
  'settings.prompt.explain': 'Explain button prompt',
  'settings.prompt.explain.hint': 'Given to a separate agent session when you press Explain. Leave blank for the built-in prompt.',
  'settings.prompt.instructions': 'Additional instructions',
  'settings.prompt.instructions.hint': 'Added to the system prompt of every agent run.',
  'settings.prompt.instructions.placeholder': 'e.g. Use British spelling.',
  'settings.allProjects': 'All projects',
  'settings.allProjectsAria': '{label} (all projects)',
  'settings.thisProjectAria': '{label} for this project',
  'settings.overrideAria': 'Override {label} in this project',
  'settings.override': 'Override in this project: {project}',
  'settings.selectTask': 'Select a task to override this for its project.',
} as const

export type MessageKey = keyof typeof en
export type Messages = Partial<Record<MessageKey, string>>
