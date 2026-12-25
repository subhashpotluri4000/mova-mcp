import type { Database } from './supabase'

export const STATUSES = ['BACKLOG', 'IN_PROGRESS', 'CODE_REVIEW', 'UAT', 'DONE'] as const
export const STAGES = ['PLANNED', 'IN_PROGRESS', 'READY_FOR_REVIEW', 'APPROVED'] as const
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const
export const TAGS = ['FEATURE', 'BUG', 'HOTFIX', 'CHORE'] as const
type Status = (typeof STATUSES)[number]
type Stage = (typeof STAGES)[number]

// Same mapping as MOVA's client portal: clients never see internal statuses.
const STAGE_OF: Record<Status, Stage> = {
  BACKLOG: 'PLANNED',
  IN_PROGRESS: 'IN_PROGRESS',
  CODE_REVIEW: 'IN_PROGRESS',
  UAT: 'READY_FOR_REVIEW',
  DONE: 'APPROVED',
}
export const statusesIn = (stage: Stage) => STATUSES.filter((s) => STAGE_OF[s] === stage)

// Row security hides whole tasks from clients, not single columns, so the columns a client
// must not see (internal description, status, priority, tag, assignee) are never asked for.
const CLIENT_COLUMNS = 'key,title,client_description,status,due_date,project:projects!inner(key,name)'
const STAFF_COLUMNS =
  'key,title,description,status,due_date,project:projects!inner(key,name),priority,tag,is_visible_to_client,estimated_hours,assignee_id,assignee:profiles!tasks_assignee_id_fkey(name)'

type TaskRow = {
  key: string
  title: string
  status: Status
  due_date: string | null
  project: { key: string; name: string }
  client_description?: string
  description?: string
  priority?: string
  tag?: string
  is_visible_to_client?: boolean
  estimated_hours?: number | null
  assignee_id?: string | null
  assignee?: { name: string } | null
}

export function selectTasks(db: Database, isClient: boolean) {
  return db
    .from('tasks')
    .select<string, TaskRow>(isClient ? CLIENT_COLUMNS : STAFF_COLUMNS, { count: 'exact' })
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
    .order('id')
}

const PREVIEW = 500
const preview = (text = '') => (text.length > PREVIEW ? `${text.slice(0, PREVIEW)}… (shortened)` : text)

export function showTask(t: TaskRow, isClient: boolean, today: string) {
  const common = {
    key: t.key,
    title: t.title,
    project: t.project.key,
    project_name: t.project.name,
    due_date: t.due_date,
    days_overdue: daysOverdue(t, today),
  }
  if (isClient) return { ...common, stage: STAGE_OF[t.status], description: preview(t.client_description) }
  return {
    ...common,
    status: t.status,
    priority: t.priority,
    tag: t.tag,
    assignee: t.assignee?.name ?? (t.assignee_id ? 'Someone outside this project' : null),
    estimated_hours: t.estimated_hours,
    visible_to_client: t.is_visible_to_client,
    description: preview(t.description),
  }
}

/** Same rule as MOVA's board: past its due date and not done. */
function daysOverdue(t: TaskRow, today: string) {
  if (!t.due_date || t.status === 'DONE') return 0
  return Math.max(0, Math.round((Date.parse(today) - Date.parse(t.due_date)) / 86_400_000))
}

export const todayIn = (timeZone: string, now = new Date()) =>
  // en-CA writes dates as yyyy-mm-dd.
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** Makes typed words safe as a "contains" search: % and _ lose their wildcard meaning. */
export function containsPattern(words: string) {
  // PostgREST always reads * as a wildcard, so it becomes "any one character".
  return `%${words.replace(/[\\%_]/g, '\\$&').replace(/\*/g, '_')}%`
}
/** Quotes a value inside PostgREST's or=(...) list, so commas and brackets cannot add filters. */
export const quoted = (value: string) => `"${value.replace(/[\\"]/g, '\\$&')}"`
