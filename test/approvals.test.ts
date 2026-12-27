// Drafts, approvals and the activity log on a local copy of MOVA's database, with real AI-app tokens (they carry a
// client_id) and normal sign-ins. These tests change data: run test/local-db/setup.sh again before repeating them.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUBLIC_KEY, startFakeSupabase, startPostgrest, tokenFor, USERS } from './fake-supabase'
import { connect } from './mcp'

const program = process.env.TEST_POSTGREST
const DEM = '10000000-0000-4000-8000-000000000001'
const PRV = '10000000-0000-4000-8000-000000000002'
type Who = keyof typeof USERS

describe.skipIf(!program)('drafts, approvals and the activity log', () => {
  let api: Awaited<ReturnType<typeof startPostgrest>>
  let supabase: Awaited<ReturnType<typeof startFakeSupabase>>
  const ai = {} as Record<Who, Awaited<ReturnType<typeof connect>>>

  beforeAll(async () => {
    api = await startPostgrest(program!, 55435, 'mova_approvals')
    supabase = await startFakeSupabase(api.url)
    vi.stubEnv('SUPABASE_URL', supabase.url)
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
    for (const who of Object.keys(USERS) as Who[]) ai[who] = await connect(await tokenFor(supabase.url, USERS[who], { claims: { client_id: 'some-ai-app' } }))
  })
  afterAll(async () => {
    await supabase.stop()
    api.stop()
  })

  /** Straight to the database, as a person or as their AI app. */
  const call = async (who: Who, method: string, path: string, body?: object, aiApp = false) => {
    const token = await tokenFor(supabase.url, USERS[who], aiApp ? { claims: { client_id: 'some-ai-app' } } : {})
    const answer = await fetch(`${api.url}/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' },
      body: body && JSON.stringify(body),
    })
    const text = await answer.text()
    return { status: answer.status, body: text ? JSON.parse(text) : undefined }
  }
  const get = async (path: string, who: Who = 'admin') => (await call(who, 'GET', path)).body
  const task = async (key: string) => (await get(`tasks?key=eq.${key}`))[0]
  const history = (key: string) => get(`activity?task_key=eq.${key}&order=at.desc,id&select=text,actor_id,visible_to_client,to_status`)
  const newest = async (who: Who) => (await get(`mcp_actions?user_id=eq.${USERS[who]}&order=created_at.desc&limit=1`, who))[0]
  const decide = (who: Who, id: string, approve = true, aiApp = false) =>
    call(who, 'POST', 'rpc/mcp_decide', { p_action: id, p_approve: approve }, aiApp)
  const propose = (who: Who, project: string, kind: string, payload: object, aiApp = true) =>
    call(who, 'POST', 'rpc/mcp_propose', { p_project: project, p_kind: kind, p_payload: payload }, aiApp)
  const mova = async () =>
    Object.fromEntries(
      await Promise.all(['tasks', 'activity', 'time_logs', 'messages', 'notifications', 'projects'].map(async (t) => [t, await get(`${t}?select=*&order=id`)])),
    )

  it('drafting every kind of change leaves MOVA exactly as it was, and says so', async () => {
    const before = await mova()
    const drafts: [Who, string, object][] = [
      ['dev', 'propose_create_task', { project: 'DEM', title: 'Fix the login bug', tag: 'BUG', assignee: 'me', due_date: '2030-05-01' }],
      ['dev', 'propose_update_task', { task: 'DEM-1', status: 'CODE_REVIEW', priority: 'LOW' }],
      ['dev', 'propose_log_time', { task: 'DEM-1', hours: 1.5, description: 'Reviewed the page' }],
      ['dev', 'propose_chat_message', { project: 'DEM', channel: 'updates', message: 'The page is ready.' }],
      ['client', 'propose_client_decision', { task: 'DEM-2', decision: 'approve' }],
    ]
    for (const [who, tool, args] of drafts) {
      const answer = await ai[who].data(tool, args as Record<string, unknown>)
      expect(answer.status, tool).toMatch(/^DRAFT ONLY/)
      expect(answer.next_step, tool).toContain('http://localhost/approvals')
      expect(await newest(who), tool).toMatchObject({ status: 'pending', ai_app: 'some-ai-app' })
    }
    expect(await mova()).toEqual(before)
  })

  it('approving a new task creates it as MOVA’s own form would, hidden from the client', async () => {
    await ai.dev.data('propose_create_task', { project: 'DEM', title: 'Fix the login bug', description: 'Fails on phones', tag: 'BUG', priority: 'HIGH', assignee: 'Devi Shah', due_date: '2030-05-01' })
    const { body } = await decide('dev', (await newest('dev')).id)
    const key = /^(DEM-\d+) created$/.exec(body)![1]
    expect(await task(key)).toMatchObject({
      title: 'Fix the login bug', description: 'Fails on phones', tag: 'BUG', priority: 'HIGH', status: 'BACKLOG', due_date: '2030-05-01',
      is_visible_to_client: false, reporter_id: USERS.dev, assignee_id: '00000000-0000-4000-8000-00000000000e',
    })
    expect(await history(key)).toEqual([{ text: 'created this bug in Backlog', actor_id: USERS.dev, visible_to_client: false, to_status: null }])
    expect((await ai.dev.data('my_proposals', { limit: 1 })).drafts[0]).toMatchObject({ status: 'approved', result: `${key} created` })
  })

  it('approving a change updates only what the draft names, with MOVA’s history lines', async () => {
    const before = await task('DEM-1')
    const { draft } = await ai.dev.data('propose_update_task', { task: 'DEM-1', status: 'UAT', assignee: 'unassigned', due_date: 'none', sprint: 'none' })
    expect(draft.details).toMatchObject({ Status: 'In Progress → UAT (client review)', Assignee: 'Dev Rao → None', Due: '2020-01-10 → None', Sprint: 'Sprint 2 → None' })
    expect(draft.notes).toEqual(['The client will see this change.'])
    expect((await decide('dev', (await newest('dev')).id)).body).toBe('DEM-1 updated')
    const after = await task('DEM-1')
    expect(after).toEqual({ ...before, status: 'UAT', assignee_id: null, due_date: null, sprint_id: null, updated_at: after.updated_at })
    const lines = (await history('DEM-1')).filter((h: any) => h.actor_id === USERS.dev).slice(0, 4)
    expect(lines).toEqual(expect.arrayContaining([
      { text: 'moved from In Progress to UAT', actor_id: USERS.dev, visible_to_client: true, to_status: 'UAT' },
      ...['unassigned', 'cleared the due date', 'removed from its sprint'].map((text) => ({ text, actor_id: USERS.dev, visible_to_client: false, to_status: null })),
    ]))
  })

  it('approving time, a message and a client decision does each of them once', async () => {
    await ai.dev.data('propose_log_time', { task: 'DEM-3', hours: 2.25, description: 'Rotated keys', billable: false })
    expect((await decide('dev', (await newest('dev')).id)).body).toBe('Time logged on DEM-3')
    expect(await get('time_logs?description=eq.Rotated%20keys')).toMatchObject([{ hours_spent: 2.25, is_billable: false, user_id: USERS.dev }])
    expect((await history('DEM-3'))[0].text).toBe('logged 2h 15m on')

    const text = 'నమస్తే 👩‍💻 "ready" <b>now</b>'
    const { draft } = await ai.client.data('propose_chat_message', { project: 'DEM', channel: 'updates', message: text })
    expect(draft.details.Message).toBe(text)
    expect((await decide('client', (await newest('client')).id)).body).toBe('Message sent')
    expect(await get(`messages?sender_id=eq.${USERS.client}&order=created_at.desc&limit=1`)).toMatchObject([{ body: text, kind: 'updates' }])

    await ai.client.data('propose_client_decision', { task: 'DEM-2', decision: 'request_changes', feedback: 'Please use a larger logo' })
    expect((await decide('client', (await newest('client')).id)).body).toBe('DEM-2: changes requested')
    expect((await task('DEM-2')).status).toBe('IN_PROGRESS')
  })

  it('rejecting changes nothing, and a decided draft cannot be decided again', async () => {
    await ai.dev.data('propose_update_task', { task: 'DEM-3', priority: 'LOW' })
    const { id } = await newest('dev')
    const before = await mova()
    expect((await decide('dev', id, false)).body).toBe('Rejected')
    for (const approve of [true, false]) expect((await decide('dev', id, approve)).body.message).toMatch(/already decided/)
    expect(await mova()).toEqual(before)
  })

  it('pressing Approve many times at once makes one change', async () => {
    await ai.dev.data('propose_log_time', { task: 'DEM-3', hours: 1, description: 'Pressed ten times' })
    const { id } = await newest('dev')
    const answers = await Promise.all(Array.from({ length: 10 }, () => decide('dev', id)))
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
    expect(await get('time_logs?description=eq.Pressed%20ten%20times')).toHaveLength(1)
  })

  it('an AI app cannot approve, reject, edit or invent a decided draft', async () => {
    await ai.admin.data('propose_update_task', { task: 'DEM-3', priority: 'MEDIUM' })
    const { id } = await newest('admin')
    const before = await mova()
    for (const approve of [true, false]) expect(await decide('admin', id, approve, true)).toMatchObject({ status: 403, body: { code: '42501' } })
    const row = { user_id: USERS.admin, project_id: DEM, kind: 'chat_message', payload: { channel: 'updates', body: 'x' }, status: 'approved' }
    // Nobody may write to these tables directly: not an AI app, and not a normal sign-in either.
    for (const aiApp of [true, false]) {
      expect((await call('admin', 'POST', 'mcp_actions', row, aiApp)).status).toBe(403)
      expect((await call('admin', 'PATCH', `mcp_actions?id=eq.${id}`, { status: 'approved', payload: {} }, aiApp)).status).toBe(403)
      expect((await call('admin', 'DELETE', `mcp_actions?id=eq.${id}`, undefined, aiApp)).status).toBe(403)
      for (const inner of ['mcp_close', 'mcp_set_result']) expect((await call('admin', 'POST', `rpc/${inner}`, { p_action: id }, aiApp)).status).toBe(404)
    }
    expect((await newest('admin')).status).toBe('pending')
    expect(await mova()).toEqual(before)
  })

  it('nobody can decide or see someone else’s draft; an admin can see it in MOVA but not decide', async () => {
    await ai.dev.data('propose_update_task', { task: 'DEM-3', priority: 'HIGH' })
    const { id } = await newest('dev')
    for (const who of ['admin', 'client', 'newcomer'] as const) expect((await decide(who, id)).body.message).toMatch(/already decided/)
    const seen = async (who: Who, aiApp: boolean) => (await call(who, 'GET', `mcp_actions?id=eq.${id}`, undefined, aiApp)).body.length
    expect([await seen('dev', true), await seen('client', false), await seen('admin', true), await seen('admin', false)]).toEqual([1, 0, 0, 1])
    expect((await task('DEM-3')).priority).toBe('CRITICAL')
  })

  it('MOVA’s rules are checked again at approval, and a refusal undoes everything', async () => {
    const internal = await task('DEM-3')
    const attempts: [Who, string, object][] = [
      ['client', 'create_task', { title: 'Client made this', priority: 'LOW', tag: 'BUG' }],
      ['client', 'update_task', { task_id: internal.id, priority: 'LOW' }],
      ['client', 'log_time', { task_id: internal.id, hours: 1, description: 'Client time', is_billable: true }],
      ['client', 'chat_message', { channel: 'internal', body: 'Client in the team chat' }],
      ['client', 'client_decision', { task_id: internal.id, decision: 'APPROVE' }],
      ['dev', 'client_decision', { task_id: (await task('DEM-1')).id, decision: 'APPROVE' }],
      ['dev', 'update_task', { task_id: internal.id, assignee_id: USERS.client }],
      ['dev', 'update_task', { task_id: (await task('PRV-1')).id, priority: 'LOW' }],
      ['dev', 'create_task', { title: 'Wrong priority', priority: 'URGENT', tag: 'BUG' }],
      ['dev', 'log_time', { task_id: internal.id, hours: 500, description: 'Too long', is_billable: true }],
      ['dev', 'chat_message', { channel: 'dm', body: 'Not a channel' }],
    ]
    const before = await mova()
    for (const [who, kind, payload] of attempts) {
      const { status, body: id } = await propose(who, DEM, kind, payload)
      expect(status, `${who} drafts ${JSON.stringify(payload)}`).toBe(200)
      expect((await decide(who, id)).status, `${who} approves ${JSON.stringify(payload)}`).toBeGreaterThanOrEqual(400)
      expect((await get(`mcp_actions?id=eq.${id}`, who))[0].status).toBe('pending')
      await decide(who, id, false)
    }
    expect(await mova()).toEqual(before)
  })

  it('drafts with unknown, missing, nested or hidden parts, or for other projects, are not saved', async () => {
    const good = { title: 'A fine title', priority: 'LOW', tag: 'BUG' }
    const bad: [string, string, unknown][] = [
      [DEM, 'create_task', { ...good, is_visible_to_client: true }],
      [DEM, 'create_task', { title: 'No priority', tag: 'BUG' }],
      [DEM, 'create_task', { ...good, description: { a: 1 } }],
      [DEM, 'create_task', { ...good, title: 'abc\u202Edef' }],
      [DEM, 'delete_task', { task_id: 'x' }],
      [DEM, 'create_task', []],
      [DEM, 'create_task', null],
      [PRV, 'create_task', good],
      ['10000000-0000-4000-8000-00000000dead', 'create_task', good],
    ]
    for (const [project, kind, payload] of bad) {
      expect((await propose('dev', project, kind, payload as object)).status, JSON.stringify([kind, payload])).toBe(400)
    }
    expect((await propose('dev', DEM, 'create_task', { ...good, description: 'x'.repeat(21_000) })).status).toBe(400)
  })

  it('the tools refuse what a person may not do, before drafting anything', async () => {
    const count = async () => (await get('mcp_actions?select=id')).length
    const before = await count()
    const refused: [Who, string, Record<string, unknown>, RegExp][] = [
      ['client', 'propose_create_task', { project: 'DEM', title: 'Nope' }, /project team/],
      ['client', 'propose_update_task', { task: 'DEM-1', status: 'DONE' }, /project team/],
      ['client', 'propose_log_time', { task: 'DEM-1', hours: 1, description: 'Nope' }, /project team/],
      ['client', 'propose_chat_message', { project: 'DEM', channel: 'internal', message: 'Nope' }, /project team/],
      ['client', 'propose_client_decision', { task: 'DEM-3', decision: 'approve' }, /No task "DEM-3"/],
      ['client', 'propose_client_decision', { task: 'DEM-2', decision: 'approve' }, /not waiting for your review/],
      ['client', 'propose_client_decision', { task: 'DEM-2', decision: 'request_changes' }, /what should change/],
      ['dev', 'propose_client_decision', { task: 'DEM-2', decision: 'approve' }, /Only client accounts/],
      ['dev', 'propose_create_task', { project: 'PRV', title: 'Nope' }, /No project "PRV"/],
      ['dev', 'propose_update_task', { task: 'PRV-1', status: 'DONE' }, /No task "PRV-1"/],
      ['dev', 'propose_update_task', { task: 'DEM-3', assignee: 'Chitra Client' }, /can't be assigned/],
      ['dev', 'propose_update_task', { task: 'DEM-3', assignee: 'dev' }, /More than one person/],
      ['dev', 'propose_update_task', { task: 'DEM-3', sprint: 'Sprint 1' }, /No open sprint/],
      ['dev', 'propose_update_task', { task: 'DEM-3', status: 'CODE_REVIEW' }, /nothing to change/],
      ['admin', 'propose_chat_message', { project: 'OWN', channel: 'updates', message: 'Nope' }, /no updates channel/],
      ['newcomer', 'propose_create_task', { project: 'DEM', title: 'Nope' }, /project team/],
    ]
    for (const [who, tool, args, reason] of refused) {
      expect(await ai[who].text(tool, args), `${who} ${tool} ${JSON.stringify(args)}`).toEqual({ isError: true, text: expect.stringMatching(reason) })
    }
    expect(await count()).toBe(before)
  })

  it('an expired draft cannot be approved, and shows as expired', async () => {
    // Drafted by the seed 25 hours ago (see setup.sh).
    const [old] = await get('mcp_actions?payload->>body=eq.An%20old%20draft', 'dev')
    expect((await decide('dev', old.id)).body.message).toMatch(/expired/)
    const { drafts } = await ai.dev.data('my_proposals', { limit: 50 })
    expect(drafts.at(-1)).toMatchObject({ status: 'expired', details: { Message: 'An old draft' } })
  })

  it('keeps at most 30 drafts waiting per person', async () => {
    const send = () => propose('newcomer', DEM, 'chat_message', { channel: 'updates', body: 'x' })
    expect((await send()).status, 'not on this project').toBe(400)
    const mine = () => propose('admin', DEM, 'chat_message', { channel: 'updates', body: 'x' })
    const answers = []
    for (let i = 0; i < 31; i++) answers.push(await mine())
    expect(answers.at(-1)!.body.message).toMatch(/already 30 drafts/)
    expect(await get(`mcp_actions?user_id=eq.${USERS.admin}&status=eq.pending`)).toHaveLength(30)
  })

  it('logs every question with who, what, where, the outcome and which AI app', async () => {
    const last = async (who: Who, viewer: Who = who, aiApp = false) =>
      (await call(viewer, 'GET', `mcp_audit?user_id=eq.${USERS[who]}&order=id.desc&limit=1`, undefined, aiApp)).body[0]
    await ai.dev.text('get_task', { key: 'dem-3' })
    expect(await last('dev')).toMatchObject({ user_id: USERS.dev, ai_app: 'some-ai-app', tool: 'get_task', project_key: 'DEM', outcome: 'ok', ms: expect.any(Number) })
    await ai.dev.text('project_summary', { project: 'PRV' })
    expect(await last('dev')).toMatchObject({ tool: 'project_summary', project_key: 'PRV', outcome: 'refused' })
    await ai.dev.client.readResource({ uri: 'mova://task/DEM-3' })
    expect(await last('dev')).toMatchObject({ tool: 'resource:task', project_key: 'DEM', outcome: 'ok' })
    // Admins see everyone's lines in MOVA. Clients and AI apps see only their own person's.
    expect(await last('dev', 'admin')).toBeDefined()
    expect(await last('dev', 'client')).toBeUndefined()
    expect(await last('dev', 'admin', true)).toBeUndefined()
  })

  it('nobody can change or delete a line of the log', async () => {
    const lines = await get('mcp_audit?select=*&order=id')
    for (const aiApp of [true, false]) {
      expect((await call('admin', 'POST', 'mcp_audit', { user_id: USERS.admin, tool: 'x', outcome: 'ok', ms: 1 }, aiApp)).status).toBe(403)
      expect((await call('admin', 'PATCH', 'mcp_audit?id=gt.0', { tool: 'x' }, aiApp)).status).toBe(403)
      expect((await call('admin', 'DELETE', 'mcp_audit?id=gt.0', undefined, aiApp)).status).toBe(403)
    }
    expect(await get('mcp_audit?select=*&order=id')).toEqual(lines)
  })
})
