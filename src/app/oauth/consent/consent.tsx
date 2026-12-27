'use client'
import { useState } from 'react'
import { plainError, SignIn, type Mova, type Settings } from '../../../components/sign-in'

type Asking = { mova: Mova; email: string; app: string; goesTo: string }

/** Where the person is sent afterwards. An AI app picks its own name, so this address is the better clue. */
function destination(address: string) {
  const { protocol, host, hostname } = new URL(address)
  if (['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return 'an app on this computer'
  return protocol === 'https:' ? host : `${protocol}//${host}`
}

export function Consent({ settings, requestId }: { settings: Settings; requestId: string }) {
  const [asking, setAsking] = useState<Asking>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()

  /** Ends this page's own sign-in, then returns to the AI app. */
  async function leave(mova: Mova, address: string) {
    await mova.auth.signOut({ scope: 'local' })
    window.location.assign(address)
  }

  async function signedIn(mova: Mova, email: string) {
    const { data, error } = await mova.auth.oauth.getAuthorizationDetails(requestId)
    if (error) return plainError(error)
    // The person allowed this app before, so Supabase sends them straight back.
    if ('redirect_url' in data) return void (await leave(mova, data.redirect_url))
    setAsking({ mova, email, app: data.client.name || 'An unnamed app', goesTo: destination(data.redirect_uri) })
  }

  async function decide(allow: boolean) {
    if (!asking) return
    setBusy(true)
    const { oauth } = asking.mova.auth
    const { data, error } = await (allow ? oauth.approveAuthorization : oauth.denyAuthorization)
      .call(oauth, requestId, { skipBrowserRedirect: true })
    if (!error) return leave(asking.mova, data.redirect_url)
    setProblem(plainError(error))
    setBusy(false)
  }

  if (!asking) {
    return (
      <SignIn settings={settings} title="Sign in to connect an AI app" onDone={signedIn}>
        <p>Use your MOVA account. You choose what happens on the next screen.</p>
      </SignIn>
    )
  }
  return (
    <section aria-live="polite">
      <h1>Let {asking.app} use your MOVA?</h1>
      <p>Signed in as <strong>{asking.email}</strong></p>
      <h2>It can</h2>
      <ul>
        <li>Read the projects, tasks, sprints, time, messages and notifications you can see</li>
        <li>See your name and email</li>
        <li>Draft changes, which wait for you on the Approvals page</li>
      </ul>
      <h2>It can’t</h2>
      <ul>
        <li>Change, add, send or delete anything in MOVA by itself</li>
        <li>See your password or change your account</li>
      </ul>
      <h2>You’ll go back to <strong>{asking.goesTo}</strong></h2>
      <p>Apps choose their own names. If you didn’t just start this yourself, or don’t know this address, press Deny.</p>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="choices">
        <button className="plain" disabled={busy} onClick={() => decide(false)}>Deny</button>
        <button disabled={busy} onClick={() => decide(true)}>{busy ? 'Please wait…' : 'Allow'}</button>
      </div>
    </section>
  )
}
