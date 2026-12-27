import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PUBLIC_KEY, startFakeSupabase, tokenFor, USERS } from './fake-supabase'
import { rawCall } from './mcp'
import { settings } from '../src/lib/env'
import { GET as directions } from '../src/app/.well-known/oauth-protected-resource/[[...path]]/route'

const TOOLS = [
  'whoami', 'list_projects', 'search_tasks', 'whats_overdue', 'project_summary', 'get_task',
  'sprint_summary', 'time_report', 'read_chat', 'my_notifications',
]
let supabase: Awaited<ReturnType<typeof startFakeSupabase>>

beforeAll(async () => {
  supabase = await startFakeSupabase()
  vi.stubEnv('SUPABASE_URL', supabase.url)
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
})
afterAll(() => supabase.stop())

async function refused(authorization?: string) {
  for (const tool of TOOLS) expect((await rawCall(tool, authorization)).status, tool).toBe(401)
  expect(supabase.requests.filter((r) => r.startsWith('/rest/')), 'the database was never asked').toEqual([])
}

describe('every tool is refused', () => {
  it('without a token', () => refused())
  it('with an empty, malformed or non-Bearer token', async () => {
    await refused('Bearer ')
    await refused('Bearer not-a-token')
    await refused('Bearer a.b.c')
    await refused(`Basic ${await tokenFor(supabase.url, USERS.dev)}`)
  })
  it('with an expired token', async () => refused(`Bearer ${await tokenFor(supabase.url, USERS.dev, { expiresIn: -10 })}`))
  it('with a token signed by someone else', async () => refused(`Bearer ${await tokenFor(supabase.url, USERS.dev, { forged: true })}`))
  it('with a valid token whose contents were changed', async () => {
    const [header, body, signature] = (await tokenFor(supabase.url, USERS.dev)).split('.')
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
    const changed = Buffer.from(JSON.stringify({ ...claims, sub: USERS.admin })).toString('base64url')
    await refused(`Bearer ${header}.${changed}.${signature}`)
  })
  it('with an unsigned ("alg none") token', async () => {
    const [, body] = (await tokenFor(supabase.url, USERS.dev)).split('.')
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    await refused(`Bearer ${header}.${body}.`)
    await refused(`Bearer ${header}.${body}.AAAA`)
  })
  it.each([
    ['another Supabase project', { iss: 'https://other.supabase.co/auth/v1' }],
    ['the master key role', { role: 'service_role' }],
    ['a visitor who is not signed in', { role: 'anon' }],
    ['another audience', { aud: 'something-else' }],
    ['an anonymous sign-in', { is_anonymous: true }],
  ])('with a correctly signed token for %s', async (_name, claims) =>
    refused(`Bearer ${await tokenFor(supabase.url, USERS.dev, { claims })}`))
})

it('only accepts the public key, never a master key', () => {
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'sb_secret_example')
  expect(() => settings()).toThrow('must be the public key')
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', PUBLIC_KEY)
})

it('refuses everyone when Supabase’s signing keys cannot be reached, and never logs the token', async () => {
  const gone = await startFakeSupabase()
  await gone.stop()
  // Supabase's library remembers signing keys per host name for 10 minutes, so use a name it hasn't seen.
  const url = gone.url.replace('127.0.0.1', 'localhost')
  const token = await tokenFor(url, USERS.dev)
  vi.stubEnv('SUPABASE_URL', url)
  vi.resetModules()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fresh = await import('./mcp')
  expect((await fresh.rawCall('whoami', `Bearer ${token}`)).status).toBe(401)
  expect(JSON.stringify(log.mock.calls)).not.toContain(token)
  log.mockRestore()
  vi.stubEnv('SUPABASE_URL', supabase.url)
})

it('a refusal says where to sign in, and those directions name this server and MOVA', async () => {
  const address = (await rawCall('whoami')).headers.get('www-authenticate')?.match(/resource_metadata="([^"]+)"/)?.[1]
  expect(address).toBe('http://localhost/.well-known/oauth-protected-resource/api/mcp')
  for (const url of [address!, 'http://localhost/.well-known/oauth-protected-resource']) {
    expect(await directions(new Request(url)).json()).toMatchObject({
      resource: 'http://localhost/api/mcp',
      authorization_servers: [`${supabase.url}/auth/v1`],
      scopes_supported: ['email'],
    })
  }
  expect(directions(new Request('http://localhost/.well-known/oauth-protected-resource/other')).status).toBe(404)
})
