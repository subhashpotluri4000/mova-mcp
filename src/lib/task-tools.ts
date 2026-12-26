import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { findProject, pageSize, projectKey, readOnly, Refusal, rows, runTool, taskKey, type Person } from './access'
import { projectSummary, taskDetails } from './summaries'
import { containsPattern, PRIORITIES, quoted, selectTasks, showTask, STAGES, STATUSES, statusesIn, TAGS } from './tasks'

async function findAssignee(me: Person, name: string) {
  if (name.toLowerCase() === 'me') return me.id
  const people = rows(
    await me.db.from('profiles').select('id,name').neq('role', 'CLIENT').ilike('name', containsPattern(name)).limit(6),
  )
  const matches = people.filter((p) => p.name.toLowerCase() === name.toLowerCase())
  const [person, another] = matches.length ? matches : people
  if (!person) throw new Refusal(`Nobody called "${name}" was found on your projects.`)
  if (another) throw new Refusal(`More than one person matches "${name}". Use their full name.`)
  return person.id as string
}

export function registerTaskTools(server: McpServer) {
  server.registerTool(
    'whoami',
    {
      title: 'Who am I in MOVA',
      description: 'Your name and role in MOVA, and the projects you are on.',
      inputSchema: z.strictObject({}),
      annotations: readOnly,
    },
    (_input, ctx) =>
      runTool('whoami', ctx.http?.authInfo, async (me) => {
        const memberships = rows(
          await me.db
            .from('project_members')
            .select('is_project_lead,project:projects!inner(key,name)')
            .eq('user_id', me.id)
            .overrideTypes<{ is_project_lead: boolean; project: { key: string; name: string } }[], { merge: false }>(),
        )
        return {
          ...me.profile,
          projects: memberships.map((m) => ({ ...m.project, you_are_lead: m.is_project_lead })),
        }
      }),
  )

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'The MOVA projects you can see, with status, client and task counts (total, open, overdue).',
      inputSchema: z.strictObject({}),
      annotations: readOnly,
    },
    (_input, ctx) =>
      runTool('list_projects', ctx.http?.authInfo, async (me) => {
        type Count = [{ count: number }]
        const projects = rows(
          await me.db
            .from('projects')
            .select('key,name,status,client,total:tasks(count),open:tasks(count),overdue:tasks(count)')
            .neq('open.status', 'DONE')
            .neq('overdue.status', 'DONE')
            .lt('overdue.due_date', me.today)
            .order('name')
            .overrideTypes<
              { key: string; name: string; status: string; client: string | null; total: Count; open: Count; overdue: Count }[],
              { merge: false }
            >(),
        )
        return {
          projects: projects.map(({ total, open, overdue, ...project }) => ({
            ...project,
            tasks: { total: total[0].count, open: open[0].count, overdue: overdue[0].count },
          })),
        }
      }),
  )

  server.registerTool(
    'search_tasks',
    {
      title: 'Search tasks',
      description:
        'Find tasks you can see in MOVA. Every filter is optional and they combine. Clients can filter by project, stage, dates and words; status, priority, tag and assignee are for the team.',
      inputSchema: z.strictObject({
        project: projectKey.optional(),
        words: z.string().trim().min(1).max(100).optional().describe('Words to look for in the task key, title or description.'),
        stage: z.enum(STAGES).optional().describe('The stage clients see. For everyone.'),
        status: z.enum(STATUSES).optional().describe('The internal status. UAT means waiting for client review. Team only.'),
        priority: z.enum(PRIORITIES).optional().describe('Team only.'),
        tag: z.enum(TAGS).optional().describe('Team only.'),
        assignee: z.string().trim().min(1).max(80).optional().describe('"me", "unassigned" or a teammate\'s name. Team only.'),
        due_from: z.iso.date().optional().describe('Due on or after this date (yyyy-mm-dd).'),
        due_to: z.iso.date().optional().describe('Due on or before this date (yyyy-mm-dd).'),
        limit: pageSize,
        offset: z.number().int().min(0).max(10_000).default(0).describe('Skip this many results, to get the next page.'),
      }),
      annotations: readOnly,
    },
    (f, ctx) =>
      runTool('search_tasks', ctx.http?.authInfo, async (me) => {
        if (me.isClient && (f.status || f.priority || f.tag || f.assignee)) {
          throw new Refusal('Status, priority, tag and assignee are only for the project team. Use stage instead.')
        }
        let query = selectTasks(me.db, me.isClient)
        if (f.project) query = query.eq('project_id', (await findProject(me.db, f.project)).id)
        if (f.stage) query = query.in('status', statusesIn(f.stage))
        if (f.status) query = query.eq('status', f.status)
        if (f.priority) query = query.eq('priority', f.priority)
        if (f.tag) query = query.eq('tag', f.tag)
        if (f.assignee?.toLowerCase() === 'unassigned') query = query.is('assignee_id', null)
        else if (f.assignee) query = query.eq('assignee_id', await findAssignee(me, f.assignee))
        if (f.due_from) query = query.gte('due_date', f.due_from)
        if (f.due_to) query = query.lte('due_date', f.due_to)
        if (f.words) {
          // Clients search only the text they can see, so a match can't hint at internal notes.
          const text = me.isClient ? 'client_description' : 'description'
          const match = `ilike.${quoted(containsPattern(f.words))}`
          query = query.or(`key.${match},title.${match},${text}.${match}`)
        }
        const result = await query.range(f.offset, f.offset + f.limit - 1)
        // The database answers 416 when the offset is past the last result.
        if (result.status === 416) throw new Refusal('There are no results that far in. Use a smaller offset.')
        const tasks = rows(result).map((t) => showTask(t, me.isClient, me.today))
        return { total: result.count, shown: tasks.length, offset: f.offset, tasks }
      }),
  )

  server.registerTool(
    'whats_overdue',
    {
      title: "What's overdue",
      description: 'Open tasks past their due date, oldest first, across your projects or in one project.',
      inputSchema: z.strictObject({ project: projectKey.optional(), limit: pageSize }),
      annotations: readOnly,
    },
    (f, ctx) =>
      runTool('whats_overdue', ctx.http?.authInfo, async (me) => {
        let query = selectTasks(me.db, me.isClient).neq('status', 'DONE').lt('due_date', me.today)
        if (f.project) query = query.eq('project_id', (await findProject(me.db, f.project)).id)
        const result = await query.limit(f.limit)
        const tasks = rows(result).map((t) => showTask(t, me.isClient, me.today))
        return { today: me.today, total: result.count, shown: tasks.length, tasks }
      }),
  )

  server.registerTool(
    'project_summary',
    {
      title: 'Project summary',
      description:
        'One project at a glance: tasks by status (by stage for clients), overdue count, active sprint for the team, and the latest activity.',
      inputSchema: z.strictObject({
        project: projectKey,
        since: z.iso.date().optional().describe('Show activity from this date on (up to 50 entries). Without it, the latest 10.'),
      }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('project_summary', ctx.http?.authInfo, (me) => projectSummary(me, f.project, f.since)),
  )

  server.registerTool(
    'get_task',
    {
      title: 'Get one task',
      description: 'Everything you can see about one task, with its history (newest first, up to 30 entries).',
      inputSchema: z.strictObject({ key: taskKey }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('get_task', ctx.http?.authInfo, (me) => taskDetails(me, f.key)),
  )
}
