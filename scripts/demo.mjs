// Shared by the two helper scripts. Reads .env.local on this PC and never prints what is in it.
import { createClient } from '@supabase/supabase-js'

export function loadSettings() {
  try {
    process.loadEnvFile('.env.local')
  } catch {
    throw new Error('.env.local was not found. Copy .env.example to .env.local and fill in the demo accounts.')
  }
}

const NAMES = { dev: 'DEMO_DEV', client: 'DEMO_CLIENT' }

/** Signs in one demo account the normal way and returns its token (valid for about an hour). */
export async function demoToken(who) {
  const prefix = NAMES[who]
  if (!prefix) throw new Error('Choose an account: "dev" or "client".')
  const email = process.env[`${prefix}_EMAIL`]?.trim()
  const password = process.env[`${prefix}_PASSWORD`]
  if (!email || !password) throw new Error(`Fill in ${prefix}_EMAIL and ${prefix}_PASSWORD in .env.local first.`)
  const { data, error } = await supabase().auth.signInWithPassword({ email, password })
  if (error) throw new Error(`MOVA did not accept the ${who} demo sign-in: ${error.message}`)
  return data.session.access_token
}

/** With a token: reads MOVA's database directly as that person, to compare with the server's answers. */
export function supabase(token) {
  const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key } = process.env
  if (!url || !key?.startsWith('sb_publishable_')) throw new Error('Check SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env.local.')
  return createClient(url, key, token ? { accessToken: async () => token } : { auth: { persistSession: false, autoRefreshToken: false } })
}
