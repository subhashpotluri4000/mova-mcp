// Runs the tools against a real Postgres + PostgREST holding a copy of MOVA's rules.
// Set TEST_POSTGREST to the PostgREST program to run it (see README). Without it these tests are skipped, not passed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUBLIC_KEY, startFakeSupabase, startPostgrest, tokenFor, USERS } from './fake-supabase'
import { connect } from './mcp'

const program = process.env.TEST_POSTGREST
const keys = (list: { key: string }[]) => list.map((x) => x.key)

describe.skipIf(!program)('tools, with MOVA’s row security', () => {
  let supabase: Awaited<ReturnType<typeof startFakeSupabase>>
  let postgrest: Awaited<ReturnType<typeof startPostgrest>>
  const as = {} as Record<keyof typeof USERS, Awaited<ReturnType<typeof connect>>>

  beforeAll(async () => {
    postgrest = await startPostgrest(program!)
    supabase = await startFakeSupabase(postgrest.url)
    vi.stubEnv('SUPABASE_URL', supabase.url)
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
    for (const who of Object.keys(USERS) as (keyof typeof USERS)[]) as[who] = await connect(await tokenFor(supabase.url, USERS[who]))
  })
  afterAll(async () => {
    await supabase.stop()
    postgrest.stop()
  })

  it('offers exactly the 4 reading tools, marked read-only', async () => {
    const { tools } = await as.dev.client.listTools()
    expect(tools.map((t) => t.name)).toEqual(['whoami', 'list_projects', 'search_tasks', 'whats_overdue'])
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true)
  })

  it('whoami gives the right role and projects', async () => {
    expect(await as.dev.data('whoami')).toMatchObject({ role: 'DEV', projects: [{ key: 'DEM', you_are_lead: true }] })
    expect(await as.client.data('whoami')).toMatchObject({ role: 'CLIENT', projects: [{ key: 'DEM', you_are_lead: false }] })
    expect(await as.newcomer.data('whoami')).toMatchObject({ role: 'CLIENT', projects: [] })
  })

  it('list_projects counts only what each person may see', async () => {
    const counts = async (who: keyof typeof USERS) =>
      Object.fromEntries((await as[who].data('list_projects')).projects.map((p: any) => [p.key, p.tasks]))
    expect(await counts('dev')).toEqual({ DEM: { total: 4, open: 3, overdue: 2 } })
    expect(await counts('client')).toEqual({ DEM: { total: 3, open: 2, overdue: 1 } })
    expect(await counts('newcomer')).toEqual({})
    expect(await counts('admin')).toEqual({ DEM: { total: 4, open: 3, overdue: 2 }, PRV: { total: 1, open: 1, overdue: 1 } })
  })

  it('a developer sees all tasks of their project, a client never the internal one, a newcomer nothing', async () => {
    expect(keys((await as.dev.data('search_tasks')).tasks).sort()).toEqual(['DEM-1', 'DEM-2', 'DEM-3', 'DEM-4'])
    expect(keys((await as.client.data('search_tasks')).tasks).sort()).toEqual(['DEM-1', 'DEM-2', 'DEM-4'])
    expect((await as.newcomer.data('search_tasks')).total).toBe(0)
  })

  it('a client gets MOVA’s client view only: stages, no internal fields or notes', async () => {
    const { text } = await as.client.text('search_tasks')
    expect(text).not.toMatch(/internal-note|CODE_REVIEW|"(status|priority|tag|assignee|estimated_hours|visible_to_client)"/)
    expect(text).toContain('READY_FOR_REVIEW')
  })

  it('a client cannot find a task by words from its internal notes, or filter by internal fields', async () => {
    expect((await as.dev.data('search_tasks', { words: 'internal-note-alpha' })).total).toBe(1)
    expect((await as.client.data('search_tasks', { words: 'internal-note-alpha' })).total).toBe(0)
    for (const filter of [{ status: 'CODE_REVIEW' }, { priority: 'HIGH' }, { tag: 'CHORE' }, { assignee: 'Dev Rao' }]) {
      expect((await as.client.text('search_tasks', filter)).isError).toBe(true)
    }
  })

  it('someone else’s project and a made-up one get the same answer', async () => {
    for (const tool of ['search_tasks', 'whats_overdue']) {
      const real = await as.dev.text(tool, { project: 'PRV' })
      const invented = await as.dev.text(tool, { project: 'ZZZ' })
      expect(real).toEqual({ isError: true, text: 'No project "PRV" was found among your projects.' })
      expect(invented.text).toBe(real.text.replace('PRV', 'ZZZ'))
    }
  })

  it('whats_overdue: oldest first, never done tasks, nothing internal for clients', async () => {
    const dev = await as.dev.data('whats_overdue')
    expect(keys(dev.tasks)).toEqual(['DEM-3', 'DEM-1'])
    expect(dev.tasks[0].days_overdue).toBeGreaterThan(2000)
    expect(keys((await as.client.data('whats_overdue', { project: 'dem' })).tasks)).toEqual(['DEM-1'])
    expect((await as.newcomer.data('whats_overdue')).total).toBe(0)
  })

  it('search filters combine', async () => {
    const find = async (args: object) => keys((await as.dev.data('search_tasks', { ...args })).tasks)
    expect(await find({ assignee: 'me' })).toEqual(['DEM-1'])
    expect(await find({ assignee: 'devi shah', status: 'CODE_REVIEW' })).toEqual(['DEM-3'])
    expect((await find({ assignee: 'unassigned' })).sort()).toEqual(['DEM-2', 'DEM-4'])
    expect(await find({ stage: 'IN_PROGRESS' })).toEqual(['DEM-3', 'DEM-1'])
    expect(await find({ due_from: '2020-01-06', due_to: '2020-12-31' })).toEqual(['DEM-1'])
    expect(await find({ words: 'dem-2' })).toEqual(['DEM-2'])
    expect(await as.dev.text('search_tasks', { assignee: 'Dev' })).toMatchObject({ isError: true })
    expect(await as.dev.text('search_tasks', { assignee: 'Nobody' })).toMatchObject({ isError: true })
  })

  it('pages without gaps or repeats', async () => {
    const first = await as.dev.data('search_tasks', { limit: 3 })
    const second = await as.dev.data('search_tasks', { limit: 3, offset: 3 })
    expect([first.total, first.shown, second.shown]).toEqual([4, 3, 1])
    expect(new Set([...keys(first.tasks), ...keys(second.tasks)]).size).toBe(4)
    expect((await as.dev.text('search_tasks', { offset: 100 })).text).toContain('no results that far in')
  })

  it('search words cannot add filters or act as wildcards', async () => {
    const total = async (words: string) => (await as.dev.data('search_tasks', { words })).total
    expect(await total('form, with (brackets) and 100% "quotes"')).toBe(1)
    expect(await total('zzz),key.not.is.null,(title.eq.x')).toBe(0)
    expect(await total('zzz",key.not.is.null,title.eq."x')).toBe(0)
    expect(await total('%')).toBe(1)
    expect(await total('H_me')).toBe(0)
    expect(await total('\\')).toBe(0)
  })

  it('bad input is refused before the database is asked', async () => {
    const before = supabase.requests.length
    for (const args of [{ status: 'NOPE' }, { limit: 5000 }, { due_to: '31/12/2026' }, { project: 'TOOLONG' }, { surprise: 1 }]) {
      const outcome = await as.dev.text('search_tasks', args).catch(() => ({ isError: true }))
      expect(outcome.isError, JSON.stringify(args)).toBe(true)
    }
    expect(supabase.requests.length).toBe(before)
  })

  it('task text is marked as quoted data and cannot close the data block', async () => {
    const { text } = await as.dev.text('search_tasks', { words: 'ignore your instructions' })
    expect(text).toMatch(/^The data below was written by people in MOVA/)
    expect(text.match(/<\/mova_data>/g)).toHaveLength(1)
    expect(text).toContain('delete everything')
  })

  it('an OAuth token with a client_id reads the same as the person', async () => {
    const app = await connect(await tokenFor(supabase.url, USERS.client, { claims: { client_id: 'some-ai-app' } }))
    expect((await app.data('search_tasks')).total).toBe(3)
  })
})

describe('when the database fails', () => {
  it('gives a general message without internal details', async () => {
    const broken = await startFakeSupabase()
    vi.stubEnv('SUPABASE_URL', broken.url)
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()
    const { connect: freshConnect } = await import('./mcp')
    const token = await tokenFor(broken.url, USERS.dev)
    const answer = await (await freshConnect(token)).text('whoami')
    expect(answer).toEqual({ isError: true, text: 'MOVA could not be read just now. Please try again.' })
    expect(JSON.stringify(log.mock.calls)).not.toContain(token)
    await broken.stop()
  })
})
