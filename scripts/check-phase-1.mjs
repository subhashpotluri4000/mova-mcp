// npm run check: runs the Phase 1 checklist against the server on this PC, using the real MOVA database.
// It only reads. It never prints tokens or passwords.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { demoToken, loadSettings, supabase } from './demo.mjs'

const SERVER = process.env.MCP_URL ?? 'http://127.0.0.1:3000/api/mcp'
const TOOLS = ['whoami', 'list_projects', 'search_tasks', 'whats_overdue']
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

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const expect = (what, actual, wanted) => (same(actual, wanted) ? undefined : `${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`)
const keys = (list) => list.map((x) => x.key).sort()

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

async function connect(token) {
  const client = new Client({ name: 'phase-1-check', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(SERVER), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  return async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args })
    const text = content[0].text
    return isError ? { refused: text } : JSON.parse(text.split('<mova_data>')[1].split('</mova_data>')[0])
  }
}

/** Breaks the signature so the token becomes a forgery. */
function forge(token) {
  const [header, body, signature] = token.split('.')
  return [header, body, signature.split('').reverse().join('')].join('.')
}

async function main() {
  loadSettings()
  await fetch(SERVER).catch(() => {
    throw new Error('The server is not running. Double-click START-MOVA-MCP.bat first and leave that window open.')
  })
  const tokens = { dev: await demoToken('dev'), client: await demoToken('client') }
  const dev = await connect(tokens.dev)
  const client = await connect(tokens.client)

  for (const [label, token] of [['no token', undefined], ['a forged token', forge(tokens.dev)]]) {
    await check(`With ${label}, every tool is refused`, async () =>
      expect('answers', await Promise.all(TOOLS.map((t) => rawStatus(t, token))), TOOLS.map(() => 401)))
  }

  await check('Demo developer: whoami says DEV and lists the Demo Project', async () => {
    const me = await dev('whoami')
    return expect('role and projects', [me.role, keys(me.projects ?? [])], ['DEV', ['DEM']])
  })
  await check('Demo client: whoami says CLIENT', async () => expect('role', (await client('whoami')).role, 'CLIENT'))

  const devTasks = (await dev('search_tasks', { project: 'DEM' })).tasks ?? []
  const clientTasks = (await client('search_tasks', { project: 'DEM' })).tasks ?? []
  const internal = keys(devTasks.filter((t) => !t.visible_to_client))
  await check('Demo developer: search_tasks shows all 4 tasks, 1 of them internal-only', () =>
    expect('tasks and internal tasks', [devTasks.length, internal.length], [4, 1]))
  await check('Demo client: search_tasks shows 3 tasks and never the internal-only one', () =>
    expect('tasks', keys(clientTasks), keys(devTasks).filter((k) => !internal.includes(k))) ??
    expect('number of tasks', clientTasks.length, 3))
  await check('Demo client: no internal details (status, priority, tag, assignee) in any task', () =>
    (clientTasks.length ? undefined : 'no tasks came back, so this could not be checked') ??
    expect('internal fields', clientTasks.flatMap((t) => Object.keys(t)).filter((f) => ['status', 'priority', 'tag', 'assignee', 'estimated_hours', 'visible_to_client'].includes(f)), []))

  for (const [who, call] of [['developer', dev], ['client', client]]) {
    await check(`Demo ${who}: only the Demo Project appears`, async () => {
      const everywhere = (await call('search_tasks', { limit: 50 })).tasks.map((t) => t.project)
      return expect('projects', [keys((await call('list_projects')).projects), [...new Set(everywhere)]], [['DEM'], ['DEM']])
    })
    await check(`Demo ${who}: whats_overdue matches MOVA's database`, async () => {
      const answer = await call('whats_overdue', { limit: 50 })
      const { data, error } = await supabase(tokens[who === 'client' ? 'client' : 'dev'])
        .from('tasks').select('key').neq('status', 'DONE').lt('due_date', answer.today)
      if (error) return `could not read the database directly: ${error.message}`
      if (!data.length) console.log('       (note: no demo task has a passed due date today, so both sides are empty)')
      return expect('overdue tasks', keys(answer.tasks), keys(data))
    })
  }
}

try {
  await main()
  console.log(failed ? `\n${failed} check(s) FAILED. Send Claude a screenshot of this window.` : '\nAll checks passed.')
} catch (error) {
  failed++
  console.error(`Could not finish: ${error.message}`)
}
process.exitCode = failed ? 1 : 0
