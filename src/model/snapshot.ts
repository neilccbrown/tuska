import { computed, reactive, type ComputedRef } from 'vue'
import { STATE_VERSION } from './persist'
import type { ChatMessage, Project, Task } from './types'
import type { UsageState } from './usage'

/**
 * The state as it is saved, with each task's and project's part remembered until that part changes. Nearly all of a large state
 * is archived transcripts, and reading all of it again for every keystroke in a prompt box made typing slow.
 *
 * Everything here reads the reactive values, so inside a watcher it also says when there is something new to save.
 */
interface Part<T> {
  json: ComputedRef<string>
  /** The same as plain objects, which the caller must not change: they are handed out again until the source changes. */
  value: ComputedRef<T>
}

function part<T extends object>(source: () => unknown): Part<T> {
  const json = computed(() => JSON.stringify(source()))
  return { json, value: computed(() => JSON.parse(json.value) as T) }
}

type TaskPart = Part<Task> & { unkeyed: ComputedRef<boolean> }
const taskParts = new WeakMap<Task, TaskPart>()
const projectParts = new WeakMap<Project, Part<Omit<Project, 'tasks'>>>()

function taskPart(task: Task): TaskPart {
  const live = reactive(task) as Task // a plain object would never be seen to change
  let p = taskParts.get(live)
  if (!p) {
    const copy = part<Task>(() => live)
    taskParts.set(live, (p = { ...copy, unkeyed: computed(() => lacksKeys(copy.value.value)) }))
  }
  return p
}

/** A project without its tasks, which are remembered one by one. */
function projectPart(project: Project): Part<Omit<Project, 'tasks'>> {
  const live = reactive(project) as Project
  let p = projectParts.get(live)
  if (!p) projectParts.set(live, (p = part(() => ({ ...live, tasks: undefined }))))
  return p
}

/** The same JSON as `serialize` gives (but with each project's tasks last). */
export function stateJson(projects: Project[], selectedId: string | undefined, usage?: UsageState): string {
  const list = projects.map((p) => `${projectPart(p).json.value.slice(0, -1)},"tasks":[${p.tasks.map((t) => taskPart(t).json.value).join(',')}]}`)
  const rest = JSON.stringify({ selectedId, usage }).slice(1, -1)
  return `{"version":${STATE_VERSION},"projects":[${list.join(',')}]${rest && `,${rest}`}}`
}

/** What to watch to know when the state needs saving: a change to a task has only that task read again. */
export function stateChanges(projects: Project[], selectedId: string | undefined, usage?: UsageState): unknown[] {
  const out: unknown[] = [selectedId, JSON.stringify(usage)]
  for (const p of projects) {
    out.push(projectPart(p).json.value)
    for (const t of p.tasks) out.push(taskPart(t).json.value)
  }
  return out
}

/** The state as objects. A task that has not changed is the very same object as last time, so comparing them costs nothing. */
export function stateObject(projects: Project[], selectedId: string | undefined, usage?: UsageState) {
  return {
    version: STATE_VERSION,
    projects: projects.map((p) => ({ ...projectPart(p).value.value, tasks: p.tasks.map((t) => taskPart(t).value.value) })),
    selectedId,
    ...(usage ? { usage: JSON.parse(JSON.stringify(usage)) as UsageState } : {}),
  }
}

type Keyed = ChatMessage & { _k?: string }
const messageLists = (t: Task): Keyed[][] => [t.messages, ...(t.engage ? messageLists(t.engage) : []), ...(t.engagements ?? []).flatMap(messageLists)]
const lacksKeys = (t: Task) => messageLists(t).some((list) => list.some((m) => !m._k))

/** Gives every message an identity, by which two clients adding to one transcript can be merged. */
export function identifyMessages(projects: Project[], newKey: () => string): void {
  for (const p of projects) {
    for (const t of p.tasks) {
      if (!taskPart(t).unkeyed.value) continue
      for (const list of messageLists(t)) for (const m of list) m._k ??= newKey()
    }
  }
}
