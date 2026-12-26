// Shared by the project_summary and get_task tools and the mova:// resources.
import { ACTIVITY_COLUMNS, showActivity, type ActivityRow } from './activity'
import { allRows, findProject, Refusal, rows, type Person } from './access'
import { daysBetween, startOfDay } from './dates'
import { settings } from './env'
import { selectTasks, showTask, STAGE_OF, STAGES, STATUSES, type Status } from './tasks'

export const percent = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0)
export const hours = (list: { hours_spent: number }[]) =>
  Math.round(list.reduce((sum, l) => sum + Number(l.hours_spent), 0) * 100) / 100

export async function projectSummary(me: Person, key: string, since?: string) {
  const { timeZone } = settings()
  const project = await findProject(me.db, key)
  const inProject = () => me.db.from('tasks').select('id', { count: 'exact', head: true }).eq('project_id', project.id)
  const countOf = async (query: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count, error } = await query
    if (error || count === null) throw new Error(`database count: ${error?.message ?? 'nothing returned'}`)
    return count
  }
  let activity = me.db.from('activity').select<string, ActivityRow>(ACTIVITY_COLUMNS, { count: 'exact' }).eq('project_id', project.id)
  if (since) activity = activity.gte('at', startOfDay(since, timeZone))

  const [counts, overdue, latest, sprints] = await Promise.all([
    Promise.all(STATUSES.map(async (s) => [s, await countOf(inProject().eq('status', s))] as const)),
    countOf(inProject().neq('status', 'DONE').lt('due_date', me.today)),
    activity.order('at', { ascending: false }).order('id').limit(since ? 50 : 10),
    me.isClient
      ? undefined
      : me.db.from('sprints').select('name,goal,starts_at,ends_at').eq('project_id', project.id).eq('state', 'ACTIVE').limit(1),
  ])
  const byStatus = Object.fromEntries(counts) as Record<Status, number>
  const total = counts.reduce((sum, [, n]) => sum + n, 0)
  const { type, client, name, status } = project
  const common = {
    project: { key, name, status, client, ...(!me.isClient && { type }) },
    today: me.today,
    tasks: { total, done: byStatus.DONE, percent_done: percent(byStatus.DONE, total), overdue },
  }
  const history = {
    activity_total: latest.count,
    activity: rows(latest).map((a) => showActivity(a, me, timeZone)),
    time_zone: timeZone,
  }
  if (me.isClient) {
    const byStage = Object.fromEntries(
      STAGES.map((stage) => [stage, STATUSES.reduce((n, s) => (STAGE_OF[s] === stage ? n + byStatus[s] : n), 0)]),
    )
    return { ...common, by_stage: byStage, ...history }
  }
  const [sprint] = rows(sprints!)
  return {
    ...common,
    by_status: byStatus,
    active_sprint: sprint ? { ...sprint, days_left: daysBetween(me.today, sprint.ends_at) } : null,
    ...history,
  }
}

export async function taskDetails(me: Person, key: string) {
  const { timeZone } = settings()
  // Same words whether the task does not exist or is hidden from this person.
  const notFound = new Refusal(`No task "${key}" was found among the tasks you can see.`)
  const [found] = rows(await me.db.from('tasks').select('id,project_id').eq('key', key).limit(1))
  if (!found) throw notFound
  const [task, history, team] = await Promise.all([
    selectTasks(me.db, me.isClient).eq('id', found.id),
    me.db
      .from('activity')
      .select<string, ActivityRow>(ACTIVITY_COLUMNS, { count: 'exact' })
      .eq('project_id', found.project_id)
      .eq('task_key', key)
      .order('at', { ascending: false })
      .order('id')
      .limit(30),
    me.isClient ? undefined : teamDetails(me, found.id),
  ])
  const [row] = rows(task)
  if (!row) throw notFound
  return {
    ...showTask(row, me.isClient, me.today, true),
    ...team,
    history_total: history.count,
    history: rows(history).map((a) => showActivity(a, me, timeZone)),
    time_zone: timeZone,
  }
}

async function teamDetails(me: Person, id: string) {
  const [extra, logs] = await Promise.all([
    me.db
      .from('tasks')
      .select('client_description,pr_url,sprint:sprints!tasks_sprint_fk(name)')
      .eq('id', id)
      .overrideTypes<{ client_description: string; pr_url: string | null; sprint: { name: string } | null }[], { merge: false }>(),
    allRows((from, to) =>
      me.db.from('time_logs').select('hours_spent', { count: 'exact' }).eq('task_id', id).order('id').range(from, to),
    ),
  ])
  const [row] = rows(extra)
  return {
    client_description: row?.client_description ?? '',
    sprint: row?.sprint?.name ?? null,
    pull_request: row?.pr_url ?? null,
    logged_hours: hours(logs),
  }
}
