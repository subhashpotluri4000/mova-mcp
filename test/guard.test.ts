// What a real AI-app token (one with a client_id) can do when it skips this server and goes straight to MOVA's
// database, on a local copy of MOVA's own tables, functions and rules with database/ai-app-guard.sql applied.
// These tests change data: run test/local-db/setup.sh again before repeating them.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUBLIC_KEY, startFakeSupabase, startPostgrest, tokenFor, USERS } from './fake-supabase'
import { connect } from './mcp'

const program = process.env.TEST_POSTGREST
const DEM = '10000000-0000-4000-8000-000000000001'
const ISSUER = 'http://test.local'
const TABLES = [
  'activity', 'chat_reads', 'messages', 'notifications', 'profiles',
  'project_members', 'projects', 'sprints', 'tasks', 'time_logs',
]
const REFUSED = { status: 403, body: { code: '42501', message: 'AI apps cannot change MOVA directly.' } }

describe.skipIf(!program)('AI-app tokens used directly on MOVA’s database', () => {
  let api: Awaited<ReturnType<typeof startPostgrest>>
  beforeAll(async () => void (api = await startPostgrest(program!, 55434, 'mova_guard')))
  afterAll(() => api.stop())

  type Who = keyof typeof USERS
  const call = async (who: Who, aiApp: boolean, method: string, path: string, body?: object) => {
    const token = await tokenFor(ISSUER, USERS[who], aiApp ? { claims: { client_id: 'some-ai-app' } } : {})
    const answer = await fetch(`${api.url}/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' },
      body: body && JSON.stringify(body),
    })
    const text = await answer.text()
    return { status: answer.status, body: text ? JSON.parse(text) : undefined }
  }
  const everything = async () =>
    Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await call('admin', false, 'GET', `${t}?select=*`)).body])))
  const task = async (key: string) => (await call('admin', false, 'GET', `tasks?key=eq.${key}`)).body[0]

  // Real changes that MOVA's own site makes, with the person who may make them.
  const changes: [string, Who, string, string, object?][] = [
    ['add a task', 'dev', 'POST', 'tasks', { project_id: DEM, title: 'From outside' }],
    ['edit a task', 'dev', 'PATCH', 'tasks?key=eq.DEM-3', { title: 'Changed title' }],
    ['add activity', 'dev', 'POST', 'activity', { project_id: DEM, actor_id: USERS.dev, text: 'wrote this' }],
    ['add a sprint', 'dev', 'POST', 'sprints', { project_id: DEM, name: 'Sprint 9', starts_at: '2030-01-01', ends_at: '2030-01-02' }],
    ['edit a sprint', 'dev', 'PATCH', 'sprints?name=eq.Sprint%202', { goal: 'Changed' }],
    ['post a message', 'dev', 'POST', 'messages', { kind: 'updates', project_id: DEM, conversation_id: 'x', sender_id: USERS.dev, body: 'Hello' }],
    ['mark a chat read', 'dev', 'POST', 'chat_reads', { conversation_id: 'ch-1' }],
    ['mark notifications read', 'dev', 'PATCH', `notifications?user_id=eq.${USERS.dev}`, { read: true }],
    ['edit their profile', 'dev', 'PATCH', `profiles?id=eq.${USERS.dev}`, { title: 'Boss' }],
    ['add a member', 'admin', 'POST', 'project_members', { project_id: DEM, user_id: USERS.admin }],
    ['edit a member', 'admin', 'PATCH', `project_members?user_id=eq.${USERS.admin}`, { is_project_lead: false }],
    ['remove a member', 'admin', 'DELETE', `project_members?user_id=eq.${USERS.admin}`],
    ['edit a project', 'admin', 'PATCH', 'projects?key=eq.OWN', { description: 'Changed description' }],
    ['add a project', 'admin', 'POST', 'projects', { name: 'Extra', slug: 'extra', key: 'EXT', type: 'INTERNAL_SAAS', description: 'Extra' }],
    ['delete a project', 'admin', 'DELETE', 'projects?key=eq.EXT'],
    ['delete a sprint', 'admin', 'DELETE', 'sprints?name=eq.Sprint%209'],
    ['delete a task', 'dev', 'DELETE', 'tasks?title=eq.From%20outside'],
  ]
  const functions: [string, Who, () => object | Promise<object>][] = [
    ['client_decide_task', 'client', async () => ({ p_task: (await task('DEM-2')).id, p_decision: 'APPROVE' })],
    ['create_project', 'admin', () => ({ p_name: 'New One', p_slug: 'new-one', p_key: 'NEW', p_type: 'INTERNAL_SAAS', p_status: 'ACTIVE', p_client: '', p_color: '#000000', p_description: 'New', p_member_ids: [] })],
    ['set_project_lead', 'admin', () => ({ p_project: DEM, p_user: USERS.dev })],
    ['set_user_company', 'admin', () => ({ target: USERS.newcomer, new_company: 'Some Co' })],
    ['set_user_role', 'admin', () => ({ target: USERS.newcomer, new_role: 'DEV' })],
    ['revoke_user_access', 'admin', () => ({ target: USERS.newcomer })],
  ]

  it('every kind of change on every table is refused, even when no row matches, and nothing changes', async () => {
    const before = await everything()
    for (const table of TABLES) {
      const column = table === 'chat_reads' ? 'user_id' : 'id'
      for (const who of ['admin', 'dev', 'client'] as const) {
        const add = await call(who, true, 'POST', table, {})
        expect(add.status, `${who} adds to ${table}`).toBe(403)
        const remove = await call(who, true, 'DELETE', `${table}?${column}=eq.${USERS.admin}`)
        expect(remove.status, `${who} deletes from ${table}`).toBe(403)
      }
    }
    for (const [what, who, method, path, body] of changes) {
      expect(await call(who, true, method, path, body), what).toMatchObject(REFUSED)
    }
    expect(await everything()).toEqual(before)
  })

  it('every MOVA function that changes something is refused, and nothing changes', async () => {
    const before = await everything()
    for (const [name, who, args] of functions) {
      expect(await call(who, true, 'POST', `rpc/${name}`, await args()), name).toMatchObject(REFUSED)
    }
    expect(await everything()).toEqual(before)
  })

  it('reading gives an AI app the same rows as the person', async () => {
    for (const who of ['admin', 'dev', 'client', 'newcomer'] as const) {
      for (const table of TABLES) {
        const own = await call(who, false, 'GET', `${table}?select=*`)
        expect(await call(who, true, 'GET', `${table}?select=*`), `${who} reads ${table}`).toEqual(own)
      }
    }
  })

  it('people signed in to MOVA itself can still make all of those changes', async () => {
    for (const [what, who, method, path, body] of changes) {
      const answer = await call(who, false, method, path, body)
      expect(answer.status, `${what}: ${JSON.stringify(answer.body)}`).toBeLessThan(300)
      expect(answer.body, `${what}: some row really changed`).not.toHaveLength(0)
    }
    for (const [name, who, args] of functions) {
      const answer = await call(who, false, 'POST', `rpc/${name}`, await args())
      expect(answer.status, `${name}: ${JSON.stringify(answer.body)}`).toBeLessThan(300)
    }
    expect((await task('DEM-2')).status).toBe('DONE')
  })

  it('counts questions per person: 60 a minute, then says how long to wait, and starts again', async () => {
    const turn = async (who: Who) => (await call(who, true, 'POST', 'rpc/mcp_take_turn', {})).body
    const first = await Promise.all(Array.from({ length: 60 }, () => turn('newcomer')))
    expect(first.every((wait) => wait === 0)).toBe(true)
    const wait = await turn('newcomer')
    expect(wait).toBeGreaterThan(0)
    expect(wait).toBeLessThanOrEqual(60)
    expect(await turn('client'), 'someone else is not held up').toBe(0)
  })

  it('the server tells someone over the limit to wait, and gives them no data', async () => {
    const supabase = await startFakeSupabase(api.url)
    vi.stubEnv('SUPABASE_URL', supabase.url)
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
    const me = await connect(await tokenFor(supabase.url, USERS.newcomer, { claims: { client_id: 'some-ai-app' } }))
    expect(await me.text('whoami')).toEqual({ text: expect.stringMatching(/^That is a lot of questions in one minute\. Wait \d+ seconds/), isError: true })
    await supabase.stop()
  })

  it('nobody can open the counter, and visitors cannot use it', async () => {
    expect((await call('admin', false, 'GET', 'mcp_usage')).status).toBe(404)
    const visitor = await fetch(`${api.url}/rpc/mcp_take_turn`, { method: 'POST' })
    expect(visitor.status).toBe(401)
  })
})
