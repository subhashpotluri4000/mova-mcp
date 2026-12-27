// npm run check: tests the server running on this PC against the real MOVA database.
// Each answer is compared with the same thing worked out separately from MOVA's own rows.
// It only reads. It never prints tokens or passwords.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { demoToken, loadSettings, supabase } from './demo.mjs'

const SERVER = process.env.MCP_URL ?? 'http://127.0.0.1:3000/api/mcp'
const ZONE = 'Asia/Kolkata'
const TOOLS = [
  'whoami', 'list_projects', 'search_tasks', 'whats_overdue', 'project_summary', 'get_task',
  'sprint_summary', 'time_report', 'read_chat', 'my_notifications',
  'propose_create_task', 'propose_update_task', 'propose_log_time', 'propose_chat_message', 'propose_client_decision', 'my_proposals',
]
const INTERNAL = /"(priority|tag|assignee|estimated_hours|logged_hours|visible_to_client|by_status|active_sprint|pull_request)"|CODE_REVIEW/
const DEM = { project: 'DEM' }
let failed = 0

async function check(label, test) {
  let problem
  try {
    problem = await test()
  } catch (error) {
    problem = error.message
  }
  if (problem) failed++
  console.log(`${problem ? '[FAIL]' : '[PASS]'} ${label}${problem ? `\n       ${problem}` : ''}`)
}
const same = (what, actual, wanted) =>
  JSON.stringify(actual) === JSON.stringify(wanted) ? undefined : `${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`
const keys = (list) => list.map((x) => x.key).sort()
const sum = (list) => Math.round(list.reduce((n, l) => n + Number(l.hours_spent), 0) * 100) / 100

/** Sends one raw tool call, the way a stranger could. */
async function rawStatus(tool, token) {
  const response = await fetch(SERVER, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }),
  })
  await response.body?.cancel()
  return response.status
}

/** Breaks the signature so the token becomes a forgery. */
function forge(token) {
  const [header, body, signature] = token.split('.')
  return [header, body, signature.split('').reverse().join('')].join('.')
}

async function connect(token) {
  const client = new Client({ name: 'mova-mcp-check', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(SERVER), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  const text = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args })
    return { text: content[0].text, isError: isError === true }
  }
  const data = async (name, args) => {
    const answer = await text(name, args)
    if (answer.isError) throw new Error(`${name} was refused: ${answer.text}`)
    return JSON.parse(answer.text.split('<mova_data>')[1].split('</mova_data>')[0])
  }
  return { client, text, data }
}

/** Everything this person may read about the Demo Project, straight from MOVA's database. */
async function readDirectly(token) {
  const db = supabase(token)
  const get = async (query) => {
    const { data, error } = await query
    if (error) throw new Error(`could not read MOVA directly: ${error.message}`)
    return data
  }
  const [project] = await get(db.from('projects').select('id').eq('key', 'DEM'))
  if (!project) throw new Error('This account cannot see the Demo Project.')
  const of = (table, columns) => get(db.from(table).select(columns).eq('project_id', project.id))
  const [projects, tasks, sprints, logs, messages, notifications] = await Promise.all([
    get(db.from('projects').select('key')),
    of('tasks', 'id,key,status,due_date,sprint_id,estimated_hours,is_visible_to_client'),
    of('sprints', 'id,name,state'),
    of('time_logs', 'task_id,hours_spent,logged_at'),
    of('messages', 'kind,body'),
    get(db.from('notifications').select('id').eq('read', false)),
  ])
  return { projects, tasks, sprints, logs, messages, notifications }
}

async function main() {
  loadSettings()
  await fetch(SERVER).catch(() => {
    throw new Error('The server is not running. Double-click START-MOVA-MCP.bat first and leave that window open.')
  })
  const tokens = { dev: await demoToken('dev'), client: await demoToken('client') }
  const people = [
    ['developer', await connect(tokens.dev), await readDirectly(tokens.dev), 'DEV'],
    ['client', await connect(tokens.client), await readDirectly(tokens.client), 'CLIENT'],
  ]
  const [[, dev, devRows], [, client, clientRows]] = people

  for (const [label, token] of [['no token', undefined], ['a forged token', forge(tokens.dev)]]) {
    await check(`With ${label}, all ${TOOLS.length} tools are refused`, async () =>
      same('answers', await Promise.all(TOOLS.map((t) => rawStatus(t, token))), TOOLS.map(() => 401)))
  }
  await check(`The server offers exactly ${TOOLS.length} tools and 2 prompts`, async () =>
    same('tools and prompts', [(await dev.client.listTools()).tools.map((t) => t.name), (await dev.client.listPrompts()).prompts.length], [TOOLS, 2]))

  for (const [who, me, db, role] of people) {
    const say = (text) => `Demo ${who}: ${text}`
    await check(say(`whoami says ${role}, and only the Demo Project appears`), async () => {
      const everywhere = (await me.data('search_tasks', { limit: 50 })).tasks.map((t) => t.project)
      return same('role and projects', [(await me.data('whoami')).role, keys((await me.data('list_projects')).projects), keys(db.projects), [...new Set(everywhere)]], [role, ['DEM'], ['DEM'], ['DEM']])
    })
    await check(say(`search_tasks finds all ${db.tasks.length} tasks they may see`), async () =>
      same('tasks', keys((await me.data('search_tasks', { ...DEM, limit: 50 })).tasks), keys(db.tasks)))
    await check(say('whats_overdue and project_summary match the database'), async () => {
      const overdue = await me.data('whats_overdue', { limit: 50 })
      const late = db.tasks.filter((t) => t.status !== 'DONE' && t.due_date && t.due_date < overdue.today)
      if (!late.length) console.log('       (note: no demo task has a passed due date yet)')
      const { tasks } = await me.data('project_summary', DEM)
      return (
        same('overdue tasks', keys(overdue.tasks), keys(late)) ??
        same('total, done, overdue', [tasks.total, tasks.done, tasks.overdue], [db.tasks.length, db.tasks.filter((t) => t.status === 'DONE').length, late.length]))
    })
    await check(say('read_chat and my_notifications match the database'), async () => {
      const chat = await me.data('read_chat', { ...DEM, channel: 'updates', limit: 50 })
      return (
        same('messages', chat.messages.map((m) => m.message).sort(), db.messages.filter((m) => m.kind === 'updates').map((m) => m.body).sort()) ??
        same('unread notifications', (await me.data('my_notifications')).total, db.notifications.length))
    })
  }

  await check('Demo developer: sprint_summary matches the database', async () => {
    const active = devRows.sprints.find((s) => s.state === 'ACTIVE')
    const answer = await dev.data('sprint_summary', DEM)
    if (!active) return same('active sprint', answer.active_sprint, null)
    const inSprint = devRows.tasks.filter((t) => t.sprint_id === active.id)
    const logs = devRows.logs.filter((l) => inSprint.some((t) => t.id === l.task_id))
    return same(
      'name, tasks, done, estimated, logged',
      [answer.sprint.name, answer.tasks.total, answer.tasks.done, answer.hours.estimated, answer.hours.logged],
      [active.name, inSprint.length, inSprint.filter((t) => t.status === 'DONE').length, sum(inSprint.map((t) => ({ hours_spent: t.estimated_hours ?? 0 }))), sum(logs)])
  })
  await check('Demo developer: time_report matches the database, without the billable split', async () => {
    const report = await dev.data('time_report', DEM)
    const day = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
    const logs = devRows.logs.filter((l) => day(l.logged_at) >= report.from && day(l.logged_at) <= report.to)
    return same('hours, billable shown', [report.total_hours, 'billable_hours' in report], [sum(logs), false])
  })

  const hidden = devRows.tasks.filter((t) => !t.is_visible_to_client)
  await check('Demo client: never gets an internal task, not even by its key', async () => {
    if (!hidden.length) return 'there is no internal task to test with'
    const answers = await Promise.all(hidden.map((t) => client.text('get_task', { key: t.key })))
    return (
      same('hidden tasks refused', answers.map((a) => a.isError && a.text.startsWith('No task')), hidden.map(() => true)) ??
      same('hidden tasks in the list', clientRows.tasks.filter((t) => hidden.some((h) => h.key === t.key)).length, 0))
  })
  await check('Demo client: sprints, time reports and internal chat are refused', async () => {
    const answers = await Promise.all([client.text('sprint_summary', DEM), client.text('time_report'), client.text('read_chat', { ...DEM, channel: 'internal' })])
    return same('refused', answers.map((a) => a.isError && a.text.includes('only for the project team')), [true, true, true])
  })
  await check('Demo client: no internal details in any answer', async () => {
    if (!clientRows.tasks.length) return 'no tasks came back, so this could not be checked'
    const answers = await Promise.all([
      client.text('search_tasks', { limit: 50 }), client.text('whats_overdue'), client.text('project_summary', DEM),
      ...clientRows.tasks.map((t) => client.text('get_task', { key: t.key })),
    ])
    const leak = answers.map((a) => a.text.match(INTERNAL)?.[0]).find(Boolean)
    return leak && `an answer contains ${leak}`
  })
}

try {
  await main()
  console.log(failed ? `\n${failed} check(s) FAILED. Send Claude a screenshot of this window.` : '\nAll checks passed.')
} catch (error) {
  failed++
  console.error(`Could not finish: ${error.message}`)
}
process.exitCode = failed ? 1 : 0
