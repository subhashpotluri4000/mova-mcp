import { createClient } from '@supabase/supabase-js'
import type { AuthInfo } from '@modelcontextprotocol/server'
import { settings } from './env'

const TIMEOUT_MS = 10_000
const fetchWithTimeout: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(init?.signal ? [init.signal] : [])]),
  })

/** Database access as the signed-in person: their token goes with every query, so MOVA's row security decides. */
export function databaseAs(token: string) {
  const { url, key } = settings()
  return createClient(url, key, { accessToken: async () => token, global: { fetch: fetchWithTimeout } })
}
export type Database = ReturnType<typeof databaseAs>

// Kept between requests so Supabase's public signing keys are cached. It never holds a session.
let authClient: ReturnType<typeof createClient> | undefined
function auth() {
  const { url, key } = settings()
  authClient ??= createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchWithTimeout },
  })
  return authClient.auth
}

/** Returns who the token belongs to, or undefined. Anything unclear is refused. */
export async function verifyToken(_req: Request, token?: string): Promise<AuthInfo | undefined> {
  if (!token) return undefined
  try {
    const { data, error } = await auth().getClaims(token)
    if (error || !data) return undefined
    const { claims } = data
    const isMovaUser =
      claims.iss === `${settings().url}/auth/v1` &&
      claims.role === 'authenticated' &&
      [claims.aud].flat().includes('authenticated') &&
      claims.is_anonymous !== true &&
      typeof claims.sub === 'string' &&
      typeof claims.exp === 'number'
    if (!isMovaUser) return undefined
    return {
      token,
      // OAuth tokens (Phase 3) name the AI app here; tokens from "npm run token" have no client_id.
      clientId: typeof claims.client_id === 'string' ? claims.client_id : 'direct',
      scopes: [],
      expiresAt: claims.exp,
      extra: { userId: claims.sub },
    }
  } catch (error) {
    // The token itself is never logged.
    console.error('[auth] could not check a token:', error instanceof Error ? error.message : 'unknown error')
    return undefined
  }
}
