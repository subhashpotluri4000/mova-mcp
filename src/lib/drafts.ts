// What a draft would do, in plain words. Used by both the tools and the Approvals page, and always worked out from
// the draft itself: an AI app's own description of a draft is never stored or shown.
import type { SupabaseClient } from '@supabase/supabase-js'

export const LABELS: Record<string, string> = {
  BACKLOG: 'Backlog', IN_PROGRESS: 'In Progress', CODE_REVIEW: 'Code Review', UAT: 'UAT (client review)', DONE: 'Done',
  LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical',
  FEATURE: 'Feature', BUG: 'Bug', HOTFIX: 'Hotfix', CHORE: 'Chore',
}

type Value = string | number | boolean | null
export type Draft = {
  id: string
  kind: 'create_task' | 'update_task' | 'log_time' | 'chat_message' | 'client_decision'
  payload: Record<string, Value>
  status: 'pending' | 'approved' | 'rejected'
  result: string | null
  ai_app: string | null
  created_at: string
  expires_at: string
  project: { key: string; name: string; type: string } | null
}
export const DRAFT_COLUMNS = 'id,kind,payload,status,result,ai_app,created_at,expires_at,project:projects(key,name,type)'
export const stateOf = (d: Draft, now = Date.now()) => (d.status === 'pending' && Date.parse(d.expires_at) <= now ? 'expired' : d.status)

type TaskNow = {
  id: string
  key: string
  title: string
  status?: string
  priority?: string
  due_date?: string | null
  is_visible_to_client?: boolean
  assignee_id?: string | null
  assignee?: { name: string } | null
  sprint?: { name: string } | null
}
export type Names = { tasks: Map<string, TaskNow>; people: Map<string, string>; sprints: Map<string, string> }
export type Line = { label: string; value: string; was?: string }
export type Description = {
  title: string
  lines: Line[]
  /** Something to know before approving, such as "the client will see this". */
  notes: string[]
  /** False when the draft points at something the person cannot see, so nobody approves it blind. */
  clear: boolean
}

const one = <T>(rows: { id: string }[] | null, value: (row: any) => T) => new Map((rows ?? []).map((r) => [r.id, value(r)]))

/** Looks up today's names and values for everything the drafts mention, as the signed-in person. */
export async function namesFor(db: SupabaseClient, drafts: Draft[], isClient: boolean): Promise<Names> {
  const ids = (key: string) => [...new Set(drafts.map((d) => d.payload[key]).filter((v): v is string => typeof v === 'string'))]
  const [tasks, people, sprints] = await Promise.all([
    // Row security hides whole tasks, not columns, so a client's page never asks for the internal ones.
    db.from('tasks').select(isClient ? 'id,key,title' : 'id,key,title,status,priority,due_date,is_visible_to_client,assignee_id,assignee:profiles!tasks_assignee_id_fkey(name),sprint:sprints!tasks_sprint_fk(name)').in('id', ids('task_id')),
    db.from('profiles').select('id,name').in('id', ids('assignee_id')),
    db.from('sprints').select('id,name').in('id', ids('sprint_id')),
  ])
  const problem = tasks.error ?? people.error ?? sprints.error
  if (problem) throw new Error(`could not read names: ${problem.message}`)
  return {
    tasks: one(tasks.data as { id: string }[] | null, (t): TaskNow => t),
    people: one(people.data, (p): string => p.name),
    sprints: one(sprints.data, (s): string => s.name),
  }
}

const NONE = 'None'
const HIDDEN = 'Something you can’t see'

export function describe(d: Draft, names: Names): Description {
  const p = d.payload
  let clear = d.project !== null
  const known = (name: string | undefined) => {
    if (name === undefined) clear = false
    return name ?? HIDDEN
  }
  const text = (key: string) => String(p[key] ?? '')
  const label = (key: string) => known(LABELS[text(key)])
  const linked = (key: string, from: Map<string, string>) => (p[key] === null ? NONE : known(from.get(text(key))))
  const task = 'task_id' in p ? names.tasks.get(text('task_id')) : undefined
  const taskName = () => known(task && `${task.key} ${task.title}`)
  const forClient = d.project?.type === 'CLIENT_WORK'
  const lines: Line[] = [{ label: 'Project', value: known(d.project ? `${d.project.key} ${d.project.name}` : undefined) }]
  const notes: string[] = []
  let title = ''

  switch (d.kind) {
    case 'create_task':
      title = 'Create a task'
      lines.push(
        { label: 'Title', value: text('title') },
        { label: 'Description', value: text('description') || NONE },
        { label: 'Priority', value: label('priority') },
        { label: 'Type', value: label('tag') },
        { label: 'Assignee', value: 'assignee_id' in p ? linked('assignee_id', names.people) : NONE },
        { label: 'Due', value: text('due_date') || NONE },
      )
      notes.push(`It starts in Backlog${forClient ? ', hidden from the client' : ''}.`)
      break
    case 'update_task':
      title = `Change ${task?.key ?? 'a task'}`
      lines.push({ label: 'Task', value: taskName() })
      if ('status' in p) lines.push({ label: 'Status', value: label('status'), was: LABELS[task?.status ?? ''] })
      if ('priority' in p) lines.push({ label: 'Priority', value: label('priority'), was: LABELS[task?.priority ?? ''] })
      if ('assignee_id' in p) {
        lines.push({
          label: 'Assignee',
          value: linked('assignee_id', names.people),
          was: task?.assignee?.name ?? (task?.assignee_id ? 'Someone outside this project' : NONE),
        })
      }
      if ('due_date' in p) lines.push({ label: 'Due', value: text('due_date') || NONE, was: task?.due_date ?? NONE })
      if ('sprint_id' in p) lines.push({ label: 'Sprint', value: linked('sprint_id', names.sprints), was: task?.sprint?.name ?? NONE })
      if ('status' in p && task?.is_visible_to_client && forClient) notes.push('The client will see this change.')
      break
    case 'log_time':
      title = `Log time on ${task?.key ?? 'a task'}`
      lines.push(
        { label: 'Task', value: taskName() },
        { label: 'Hours', value: text('hours') },
        { label: 'Work done', value: text('description') },
        { label: 'Billable', value: p.is_billable === true ? 'Yes' : 'No' },
      )
      notes.push('MOVA dates the entry at the moment you approve it.')
      break
    case 'chat_message': {
      const updates = p.channel === 'updates'
      if (!updates && p.channel !== 'internal') clear = false
      title = 'Send a chat message'
      lines.push(
        { label: 'Channel', value: updates ? '#project-updates (shared with the client)' : '#project-internal (team only)' },
        { label: 'Message', value: text('body') },
      )
      notes.push(updates ? 'The client will see this. It is sent under your name.' : 'It is sent under your name.')
      break
    }
    case 'client_decision': {
      const approve = p.decision === 'APPROVE'
      if (!approve && p.decision !== 'CHANGES') clear = false
      title = `${approve ? 'Approve' : 'Request changes on'} ${task?.key ?? 'a task'}`
      lines.push(
        { label: 'Task', value: taskName() },
        { label: 'Decision', value: approve ? 'Approve this deliverable' : 'Request changes' },
      )
      if (text('feedback')) lines.push({ label: 'Feedback', value: text('feedback') })
      // MOVA drops feedback that comes with an approval, so say so instead of letting it look sent.
      if (approve && text('feedback')) notes.push('MOVA doesn’t keep feedback on an approval.')
      notes.push('The project team will see your decision.')
    }
  }
  return { title, lines, notes, clear }
}
