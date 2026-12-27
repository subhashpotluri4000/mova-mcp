'use client'
import { createClient } from '@supabase/supabase-js'
import { useState, type FormEvent, type ReactNode } from 'react'

export type Settings = { url: string; publicKey: string }
export type Mova = ReturnType<typeof openMova>

/** The sign-in lives in this page's memory only: nothing is saved in the browser, and leaving the page ends it. */
function openMova({ url, publicKey }: Settings) {
  return createClient(url, publicKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
}

export function plainError(error: { code?: string; status?: number; message: string }) {
  if (error.code === 'invalid_credentials') return 'Wrong email or password.'
  if (error.code === 'email_not_confirmed') return 'Confirm your email first: open the link MOVA sent you.'
  if (error.status === 429) return 'Too many attempts. Wait a few minutes, then try again.'
  if (error.code === 'oauth_authorization_not_found' || error.code === 'validation_failed') {
    return 'This request has expired or was already used. Go back to your AI app and connect again.'
  }
  return 'MOVA could not be reached just now. Please try again.'
}

/** Sends the password straight from this page to MOVA's sign-in service. Our server never sees it. */
export function SignIn({ settings, title, children, onDone }: {
  settings: Settings
  title: string
  children: ReactNode
  onDone: (mova: Mova, email: string) => Promise<string | undefined>
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email')).trim()
    setBusy(true)
    setProblem(undefined)
    const mova = openMova(settings)
    const { error } = await mova.auth.signInWithPassword({ email, password: String(form.get('password')) })
    const after = error ? plainError(error) : await onDone(mova, email)
    if (after) {
      if (!error) await mova.auth.signOut({ scope: 'local' })
      setProblem(after)
      setBusy(false)
    }
  }

  return (
    <form method="post" onSubmit={submit}>
      <h1>{title}</h1>
      {children}
      <label htmlFor="email">Email</label>
      <input id="email" name="email" type="email" autoComplete="username" required />
      <label htmlFor="password">Password</label>
      <input id="password" name="password" type="password" autoComplete="current-password" required />
      {problem && <p className="error" role="alert">{problem}</p>}
      <button disabled={busy}>{busy ? 'Please wait…' : 'Sign in'}</button>
    </form>
  )
}
