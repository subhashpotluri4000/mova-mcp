'use client'
import { useState } from 'react'
import { plainError, SignIn, type Mova, type Settings } from '../../components/sign-in'

type App = { id: string; name: string; since: string }

export function ConnectedApps({ settings }: { settings: Settings }) {
  const [mova, setMova] = useState<Mova>()
  const [apps, setApps] = useState<App[]>([])
  const [busy, setBusy] = useState<string>()
  const [message, setMessage] = useState<string>()

  async function signedIn(signedInMova: Mova) {
    const { data, error } = await signedInMova.auth.oauth.listGrants()
    if (error) return plainError(error)
    const day = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' })
    setApps(data.map((g) => ({ id: g.client.id, name: g.client.name || 'An unnamed app', since: day.format(new Date(g.granted_at)) })))
    setMova(signedInMova)
  }

  async function disconnect(app: App) {
    if (!mova) return
    setBusy(app.id)
    const { error } = await mova.auth.oauth.revokeGrant({ clientId: app.id })
    setBusy(undefined)
    if (error) return setMessage(plainError(error))
    setApps((all) => all.filter((a) => a.id !== app.id))
    setMessage(`${app.name} is disconnected. It may still be able to read for up to an hour, until its last pass runs out.`)
  }

  if (!mova) {
    return (
      <SignIn settings={settings} title="Your connected AI apps" onDone={signedIn}>
        <p>Sign in to see which apps can read your MOVA, and to disconnect them.</p>
      </SignIn>
    )
  }
  return (
    <>
      <h1>Your connected AI apps</h1>
      <p>{apps.length ? 'These apps can read what you can see in MOVA.' : 'No AI app is connected to your account.'}</p>
      {apps.length > 0 && (
        <ul className="apps">
          {apps.map((app) => (
            <li key={app.id}>
              <div><strong>{app.name}</strong><small>Connected {app.since}</small></div>
              <button className="plain" disabled={!!busy} aria-label={`Disconnect ${app.name}`} onClick={() => disconnect(app)}>
                {busy === app.id ? 'Please wait…' : 'Disconnect'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status">{message}</p>
    </>
  )
}
