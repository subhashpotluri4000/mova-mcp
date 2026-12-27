import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { findProject, projectKey, readOnly, Refusal, requireTeam, rows, runTool, taskKey, type Person } from './access'
import { localTime } from './dates'
import { describe, DRAFT_COLUMNS, namesFor, stateOf, type Description, type Draft } from './drafts'
import { settings } from './env'
import { PRIORITIES, STATUSES, TAGS } from './tasks'

const drafting = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const NOT_YET = 'Only saves a draft: nothing changes in MOVA until the person approves it on the Approvals page.'

const inWords = ({ title, lines, notes }: Description) => ({
  what: title,
  details: Object.fromEntries(lines.map((l) => [l.label, l.was === undefined ? l.value : `${l.was} → ${l.value}`])),
  notes,
})

async function readDrafts(me: Person, limit: number, id?: string) {
  let query = me.db.from('mcp_actions').select<string, Draft>(DRAFT_COLUMNS).eq('user_id', me.id)
  if (id) query = query.eq('id', id)
  const drafts = rows(await query.order('created_at', { ascending: false }).order('id').limit(limit))
  const names = await namesFor(me.db, drafts, me.isClient)
  return drafts.map((d) => ({ draft: d, description: describe(d, names) }))
}

async function saveDraft(me: Person, projectId: string, kind: Draft['kind'], payload: Draft['payload']) {
  const { data: id, error } = await me.db.rpc('mcp_propose', { p_project: projectId, p_kind: kind, p_payload: payload })
  // P0001 is a message written for people in mcp_propose. Anything else is a fault.
  if (error?.code === 'P0001') throw new Refusal(error.message)
  if (error) throw new Error(`could not save a draft: ${error.message}`)
  const [saved] = await readDrafts(me, 1, id as string)
  return {
    status: 'DRAFT ONLY. Nothing has changed in MOVA yet.',
    next_step: `Ask the person to open ${me.approvalsPage}, read the draft and press Approve or Reject. It expires in 24 hours.`,
    draft: inWords(saved.description),
  }
}

type TaskFound = {
  id: string
  project_id: string
  status: string
  priority: string
  assignee_id: string | null
  due_date: string | null
  sprint_id: string | null
}
async function findTask(me: Person, key: string) {
  const [task] = rows(
    await me.db.from('tasks').select<string, TaskFound>('id,project_id,status,priority,assignee_id,due_date,sprint_id').eq('key', key).limit(1),
  )
  if (!task) throw new Refusal(`No task "${key}" was found among your tasks.`)
  return task
}

/** Only developers and admins on the project can be assigned, the same rule as MOVA's form. */
async function findTeammate(me: Person, projectId: string, name: string) {
  const members = rows(
    await me.db
      .from('project_members')
      .select<string, { person: { id: string; name: string; role: string } }>('person:profiles!inner(id,name,role)')
      .eq('project_id', projectId),
  )
  const wanted = name.toLowerCase()
  const team = members.map((m) => m.person).filter((p) => p.role !== 'CLIENT')
  const exact = team.filter((p) => (wanted === 'me' ? p.id === me.id : p.name.toLowerCase() === wanted))
  const [person, another] = exact.length ? exact : team.filter((p) => p.name.toLowerCase().includes(wanted))
  if (!person) throw new Refusal(`"${name}" is not a developer or admin on this project, so they can't be assigned.`)
  if (another) throw new Refusal(`More than one person matches "${name}". Use their full name.`)
  return person.id
}

async function findSprint(me: Person, projectId: string, name: string) {
  const sprints = rows(await me.db.from('sprints').select('id,name,state').eq('project_id', projectId).neq('state', 'COMPLETED'))
  const wanted = name.toLowerCase()
  const sprint = sprints.find((s) => (wanted === 'active' ? s.state === 'ACTIVE' : s.name.toLowerCase() === wanted))
  if (!sprint) throw new Refusal(`No open sprint "${name}" was found in this project.`)
  return sprint.id as string
}

const assignee = z.string().trim().min(1).max(80)
const dueDate = z.iso.date()

export function registerDraftTools(server: McpServer) {
  server.registerTool(
    'propose_create_task',
    {
      title: 'Draft a new task',
      description: `Drafts a new task. ${NOT_YET} For the project team.`,
      inputSchema: z.strictObject({
        project: projectKey,
        title: z.string().trim().min(3).max(120),
        description: z.string().trim().max(4000).default('').describe('Internal notes. The client never sees these.'),
        priority: z.enum(PRIORITIES).default('MEDIUM'),
        tag: z.enum(TAGS).default('FEATURE'),
        assignee: assignee.optional().describe('"me" or a teammate\'s name. Leave out for nobody.'),
        due_date: dueDate.optional().describe('yyyy-mm-dd'),
      }),
      annotations: drafting,
    },
    (f, ctx) =>
      runTool('propose_create_task', ctx, f, async (me) => {
        requireTeam(me, 'New tasks')
        const project = await findProject(me.db, f.project)
        return saveDraft(me, project.id, 'create_task', {
          title: f.title,
          description: f.description,
          priority: f.priority,
          tag: f.tag,
          ...(f.assignee && { assignee_id: await findTeammate(me, project.id, f.assignee) }),
          ...(f.due_date && { due_date: f.due_date }),
        })
      }),
  )

  server.registerTool(
    'propose_update_task',
    {
      title: 'Draft a change to a task',
      description: `Drafts a change to a task's status, assignee, priority, due date or sprint. ${NOT_YET} For the project team.`,
      inputSchema: z.strictObject({
        task: taskKey,
        status: z.enum(STATUSES).optional().describe('UAT means waiting for client review.'),
        assignee: assignee.optional().describe('"me", a teammate\'s name, or "unassigned".'),
        priority: z.enum(PRIORITIES).optional(),
        due_date: z.union([dueDate, z.literal('none')]).optional().describe('yyyy-mm-dd, or "none" to clear it.'),
        sprint: z.string().trim().min(1).max(100).optional().describe('A sprint name, "active", or "none" to take it out.'),
      }),
      annotations: drafting,
    },
    (f, ctx) =>
      runTool('propose_update_task', ctx, f, async (me) => {
        requireTeam(me, 'Task changes')
        const task = await findTask(me, f.task)
        const wanted: Partial<TaskFound> = {}
        if (f.status) wanted.status = f.status
        if (f.priority) wanted.priority = f.priority
        if (f.assignee) {
          wanted.assignee_id = f.assignee.toLowerCase() === 'unassigned' ? null : await findTeammate(me, task.project_id, f.assignee)
        }
        if (f.due_date) wanted.due_date = f.due_date === 'none' ? null : f.due_date
        if (f.sprint) wanted.sprint_id = f.sprint.toLowerCase() === 'none' ? null : await findSprint(me, task.project_id, f.sprint)
        const changes = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => task[key as keyof TaskFound] !== value))
        if (!Object.keys(changes).length) throw new Refusal(`${f.task} already looks like that, so there is nothing to change.`)
        return saveDraft(me, task.project_id, 'update_task', { task_id: task.id, ...changes })
      }),
  )

  server.registerTool(
    'propose_log_time',
    {
      title: 'Draft a time entry',
      description: `Drafts a time entry for the signed-in person on a task. MOVA dates it when it is approved. ${NOT_YET} For the project team.`,
      inputSchema: z.strictObject({
        task: taskKey,
        hours: z.number().min(0.01).max(24).multipleOf(0.01).describe('Hours as a number, e.g. 1.5'),
        description: z.string().trim().min(3).max(200).describe('What was done.'),
        billable: z.boolean().default(true),
      }),
      annotations: drafting,
    },
    (f, ctx) =>
      runTool('propose_log_time', ctx, f, async (me) => {
        requireTeam(me, 'Time entries')
        const task = await findTask(me, f.task)
        return saveDraft(me, task.project_id, 'log_time', {
          task_id: task.id,
          hours: f.hours,
          description: f.description,
          is_billable: f.billable,
        })
      }),
  )

  server.registerTool(
    'propose_chat_message',
    {
      title: 'Draft a chat message',
      description: `Drafts a message to a project channel, under the person's own name. "updates" is shared with the client; "internal" is for the team only. ${NOT_YET}`,
      inputSchema: z.strictObject({
        project: projectKey,
        channel: z.enum(['updates', 'internal']),
        message: z.string().trim().min(1).max(2000),
      }),
      annotations: drafting,
    },
    (f, ctx) =>
      runTool('propose_chat_message', ctx, f, async (me) => {
        if (f.channel === 'internal') requireTeam(me, 'Internal chats')
        const project = await findProject(me.db, f.project)
        if (f.channel === 'updates' && project.type !== 'CLIENT_WORK') {
          throw new Refusal(`${f.project} is an internal project, so it has no updates channel.`)
        }
        return saveDraft(me, project.id, 'chat_message', { channel: f.channel, body: f.message })
      }),
  )

  server.registerTool(
    'propose_client_decision',
    {
      title: "Draft a client's decision",
      description: `For clients: drafts an approval or a request for changes on a task that is ready for review. ${NOT_YET}`,
      inputSchema: z.strictObject({
        task: taskKey,
        decision: z.enum(['approve', 'request_changes']),
        feedback: z.string().trim().min(5).max(2000).optional().describe('What should change. Needed for request_changes.'),
      }),
      annotations: drafting,
    },
    (f, ctx) =>
      runTool('propose_client_decision', ctx, f, async (me) => {
        if (!me.isClient) throw new Refusal('Only client accounts can approve work or request changes.')
        const approve = f.decision === 'approve'
        if (!approve && !f.feedback) throw new Refusal('Say what should change, in the feedback.')
        if (approve && f.feedback) throw new Refusal('MOVA keeps no feedback on an approval. Leave it out, or send it as a chat message.')
        const task = await findTask(me, f.task)
        if (task.status !== 'UAT') throw new Refusal(`${f.task} is not waiting for your review.`)
        return saveDraft(me, task.project_id, 'client_decision', {
          task_id: task.id,
          decision: approve ? 'APPROVE' : 'CHANGES',
          ...(f.feedback && { feedback: f.feedback }),
        })
      }),
  )

  server.registerTool(
    'my_proposals',
    {
      title: 'My drafts',
      description: 'The drafts made for you and what happened to them: pending, approved, rejected or expired. Newest first.',
      inputSchema: z.strictObject({ limit: z.number().int().min(1).max(50).default(10) }),
      annotations: readOnly,
    },
    (f, ctx) =>
      runTool('my_proposals', ctx, {}, async (me) => {
        const { timeZone } = settings()
        const drafts = await readDrafts(me, f.limit)
        return {
          approvals_page: me.approvalsPage,
          time_zone: timeZone,
          drafts: drafts.map(({ draft, description }) => ({
            status: stateOf(draft),
            result: draft.result,
            drafted: localTime(draft.created_at, timeZone),
            ...inWords(description),
          })),
        }
      }),
  )
}
