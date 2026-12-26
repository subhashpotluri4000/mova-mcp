import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { allRows, findProject, projectKey, readOnly, Refusal, requireTeam, rows, runTool, type Person } from './access'
import { addDays, daysBetween, startOfDay } from './dates'
import { settings } from './env'
import { hours, percent } from './summaries'
import { daysOverdue, type Status } from './tasks'

type SprintTask = {
  id: string
  key: string
  title: string
  status: Status
  due_date: string | null
  estimated_hours: number | null
  assignee: { name: string } | null
}

/** Why an open task may not make the sprint. Each reason is a plain fact from MOVA, not a guess. */
function risks(t: SprintTask, logged: number, today: string, endsAt: string) {
  if (t.status === 'DONE') return []
  const late = daysOverdue(t, today)
  return [
    late > 0 && `overdue by ${late} day${late === 1 ? '' : 's'}`,
    today > endsAt && 'the sprint has ended',
    t.due_date && t.due_date > endsAt && 'due after the sprint ends',
    t.estimated_hours !== null && logged > t.estimated_hours && `${logged} hours logged, ${t.estimated_hours} estimated`,
    t.status === 'BACKLOG' && today <= endsAt && daysBetween(today, endsAt) <= 2 && 'not started, and the sprint is about to end',
  ].filter((reason) => typeof reason === 'string')
}

async function sprintSummary(me: Person, key: string, name?: string) {
  requireTeam(me, 'Sprints')
  const project = await findProject(me.db, key)
  const sprints = rows(
    await me.db.from('sprints').select('id,name,goal,state,starts_at,ends_at').eq('project_id', project.id).order('starts_at'),
  )
  const sprint = name
    ? sprints.find((s) => s.name.trim().toLowerCase() === name.toLowerCase())
    : sprints.find((s) => s.state === 'ACTIVE')
  const others = sprints.map((s) => ({ name: s.name, state: s.state, starts_at: s.starts_at, ends_at: s.ends_at }))
  if (!sprint) {
    if (name) throw new Refusal(`No sprint called "${name}" was found in ${key}. Leave it out to see the active one.`)
    return { project: key, active_sprint: null, sprints: others }
  }
  const tasks = await allRows((from, to) =>
    me.db
      .from('tasks')
      .select<string, SprintTask>('id,key,title,status,due_date,estimated_hours,assignee:profiles!tasks_assignee_id_fkey(name)', { count: 'exact' })
      .eq('sprint_id', sprint.id)
      .order('id')
      .range(from, to),
  )
  const logs = await allRows((from, to) =>
    me.db
      .from('time_logs')
      .select<string, { task_id: string; hours_spent: number }>('task_id,hours_spent,task:tasks!inner(sprint_id)', { count: 'exact' })
      .eq('task.sprint_id', sprint.id)
      .order('id')
      .range(from, to),
  )
  const done = tasks.filter((t) => t.status === 'DONE').length
  return {
    project: key,
    today: me.today,
    sprint: {
      name: sprint.name,
      goal: sprint.goal,
      state: sprint.state,
      starts_at: sprint.starts_at,
      ends_at: sprint.ends_at,
      days_left: daysBetween(me.today, sprint.ends_at),
    },
    tasks: { total: tasks.length, done, percent_done: percent(done, tasks.length) },
    hours: {
      estimated: hours(tasks.map((t) => ({ hours_spent: t.estimated_hours ?? 0 }))),
      logged: hours(logs),
      tasks_without_estimate: tasks.filter((t) => t.estimated_hours === null).length,
    },
    at_risk:
      sprint.state === 'COMPLETED'
        ? []
        : tasks
            .map((t) => ({
              key: t.key,
              title: t.title,
              status: t.status,
              assignee: t.assignee?.name ?? null,
              reasons: risks(t, hours(logs.filter((l) => l.task_id === t.id)), me.today, sprint.ends_at),
            }))
            .filter((t) => t.reasons.length),
    unfinished: tasks.filter((t) => t.status !== 'DONE').map((t) => ({ key: t.key, title: t.title, status: t.status })),
    all_sprints: others,
  }
}

type LogRow = {
  hours_spent: number
  is_billable: boolean
  person: { name: string } | null
  task: { key: string; title: string }
}

/** Adds up hours per name, most hours first. */
function hoursBy(logs: LogRow[], nameOf: (l: LogRow) => string) {
  const groups = new Map<string, LogRow[]>()
  for (const log of logs) groups.set(nameOf(log), [...(groups.get(nameOf(log)) ?? []), log])
  return [...groups]
    .map(([name, list]) => ({ name, hours: hours(list) }))
    .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name))
}

async function timeReport(me: Person, f: { project?: string; from?: string; to?: string }) {
  requireTeam(me, 'Time reports')
  const { timeZone } = settings()
  const to = f.to ?? me.today
  const from = f.from ?? addDays(to, -6)
  if (from > to) throw new Refusal('The start date is after the end date.')
  if (daysBetween(from, to) > 366) throw new Refusal('Choose a period of up to one year.')
  const project = f.project && (await findProject(me.db, f.project))
  const logs = await allRows((first, last) => {
    const query = me.db
      .from('time_logs')
      .select<string, LogRow>(
        'hours_spent,is_billable,person:profiles!time_logs_user_id_fkey(name),task:tasks!time_logs_task_id_fkey!inner(key,title)',
        { count: 'exact' },
      )
      .gte('logged_at', startOfDay(from, timeZone))
      .lt('logged_at', startOfDay(addDays(to, 1), timeZone))
    return (project ? query.eq('project_id', project.id) : query).order('id').range(first, last)
  })
  return {
    project: f.project ?? 'all your projects',
    from,
    to,
    time_zone: timeZone,
    entries: logs.length,
    total_hours: hours(logs),
    by_person: hoursBy(logs, (l) => l.person?.name ?? 'Someone'),
    by_task: hoursBy(logs, (l) => `${l.task.key} ${l.task.title}`),
    // MOVA shows the billable split to admins only.
    ...(me.profile.role === 'ADMIN' && {
      billable_hours: hours(logs.filter((l) => l.is_billable)),
      non_billable_hours: hours(logs.filter((l) => !l.is_billable)),
    }),
  }
}

export function registerTeamTools(server: McpServer) {
  server.registerTool(
    'sprint_summary',
    {
      title: 'Sprint summary',
      description:
        'How a sprint is going: tasks done, hours estimated and logged, and tasks at risk with the reason. Uses the active sprint unless you name one. For the project team only.',
      inputSchema: z.strictObject({
        project: projectKey,
        sprint: z.string().trim().min(1).max(80).optional().describe('The sprint name. Leave out for the active sprint.'),
      }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('sprint_summary', ctx.http?.authInfo, (me) => sprintSummary(me, f.project, f.sprint)),
  )
  server.registerTool(
    'time_report',
    {
      title: 'Time report',
      description:
        'Hours logged by person and by task between two dates (both included). Covers the last 7 days unless you give dates. For the project team only; admins also get the billable split.',
      inputSchema: z.strictObject({
        project: projectKey.optional(),
        from: z.iso.date().optional().describe('First day, yyyy-mm-dd.'),
        to: z.iso.date().optional().describe('Last day, yyyy-mm-dd. Today if left out.'),
      }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('time_report', ctx.http?.authInfo, (me) => timeReport(me, f)),
  )
}
