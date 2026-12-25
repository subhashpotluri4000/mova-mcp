function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is missing. Copy .env.example to .env.local.`)
  return value
}

/** Read when a request arrives, so a missing setting fails that request with a clear log line. */
export function settings() {
  const url = required('SUPABASE_URL').replace(/\/+$/, '')
  const key = required('SUPABASE_PUBLISHABLE_KEY')
  // Only the public key is ever accepted, so MOVA's master key cannot be used by mistake.
  if (!key.startsWith('sb_publishable_')) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY must be the public key (it starts with sb_publishable_).')
  }
  return { url, key, timeZone: process.env.MOVA_TIMEZONE?.trim() || 'Asia/Kolkata' }
}
