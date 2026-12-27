// Stands in for Supabase in tests: hands out signing keys and sign-ins, and passes data requests to a
// real PostgREST (the same data API Supabase runs) when one is available.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'

export const PUBLIC_KEY = 'sb_publishable_test'
export const USERS = {
  admin: '00000000-0000-4000-8000-00000000000a',
  dev: '00000000-0000-4000-8000-00000000000d',
  client: '00000000-0000-4000-8000-00000000000c',
  newcomer: '00000000-0000-4000-8000-00000000000f',
}

const real = await generateKeyPair('ES256', { extractable: true })
const stranger = await generateKeyPair('ES256')
const publicJwk = { ...(await exportJWK(real.publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' }
const jwks = { keys: [publicJwk] }

type Changes = { claims?: JWTPayload; expiresIn?: number; forged?: boolean }
export async function tokenFor(url: string, sub: string, { claims = {}, expiresIn = 3600, forged = false }: Changes = {}) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({ role: 'authenticated', aud: 'authenticated', iss: `${url}/auth/v1`, sub, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key', typ: 'JWT' })
    .setIssuedAt(now - 60)
    .setExpirationTime(now + expiresIn)
    .sign((forged ? stranger : real).privateKey)
}

/** passwords: email -> [password, user id], for testing the helper scripts. */
export async function startFakeSupabase(postgrest?: string, passwords: Record<string, [string, string]> = {}) {
  const requests: string[] = []
  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const path = req.url ?? ''
    requests.push(path)
    if (path.startsWith('/auth/v1/.well-known/jwks.json')) return send(200, jwks)
    if (path.startsWith('/auth/v1/token')) {
      let body = ''
      for await (const chunk of req) body += chunk
      const { email, password } = JSON.parse(body)
      const [wanted, id] = passwords[email] ?? []
      if (!id || password !== wanted) return send(400, { code: 'invalid_credentials', message: 'Invalid login credentials' })
      return send(200, { access_token: await tokenFor(url, id), token_type: 'bearer', expires_in: 3600, refresh_token: 'x', user: { id } })
    }
    if (path.startsWith('/rest/v1/') && postgrest) {
      const headers = Object.fromEntries(
        Object.entries(req.headers).filter(([k, v]) => typeof v === 'string' && !['host', 'connection', 'content-length', 'transfer-encoding'].includes(k)),
      ) as Record<string, string>
      const body = req.method === 'POST' ? await new Response(Readable.toWeb(req) as BodyInit).text() : undefined
      const answer = await fetch(postgrest + path.slice('/rest/v1'.length), { method: req.method, headers, body })
      const range = answer.headers.get('content-range')
      res.writeHead(answer.status, { 'content-type': 'application/json', ...(range && { 'content-range': range }) })
      return res.end(await answer.text())
    }
    return send(401, { message: 'refused' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  const url = `http://127.0.0.1:${address.port}`
  return { url, requests, stop: () => new Promise((done) => server.close(done)) }
}

/** Starts PostgREST against the local test database, trusting this run's signing key. */
export async function startPostgrest(program: string, port = 55433, database = 'mova_test') {
  const child = spawn(program, [], {
    env: {
      NODE_ENV: 'test',
      PGRST_DB_URI: `postgres://authenticator:local-test-only@127.0.0.1:55432/${database}`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_SERVER_PORT: String(port),
      PGRST_JWT_SECRET: JSON.stringify(jwks),
      PGRST_JWT_AUD: 'authenticated',
    },
    stdio: 'ignore',
  })
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) {
    if ((await fetch(url).catch(() => undefined))?.ok) return { url, stop: () => child.kill() }
    await new Promise((r) => setTimeout(r, 100))
  }
  child.kill()
  throw new Error('PostgREST did not start. Is the test database running?')
}
