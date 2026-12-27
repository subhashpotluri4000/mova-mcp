'use client'
import { useState } from 'react'
import { SignIn, type Mova, type Settings } from '../../components/sign-in'
import { localTime } from '../../lib/dates'
import { describe, DRAFT_COLUMNS, namesFor, stateOf, type Description, type Draft } from '../../lib/drafts'

type Item = { draft: Draft; description: Description }
type Call = { id: number; at: string; ai_app: string | null; tool: string; project_key: string | null; outcome: string; ms: number }
type Message = { text: string; bad?: boolean }
type Me = { id: string; isClient: boolean }
type View = { me: Me; waiting: Item[]; decided: Item[]; calls: Call[]; apps: Map<string, string> }

const PROBLEM = 'MOVA could not be reached just now. Please try again.'
const OUTCOMES: Record<string, string> = { ok: 'Answered', refused: 'Refused', error: 'Failed' }
const STATES: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', expired: 'Expired' }

async function load(mova: Mova, me: Me): Promise<View> {
  const [drafts, calls, grants] = await Promise.all([
    // Admins may see everyone's drafts, but people only decide on their own.
    mova.from('mcp_actions').select<string, Draft>(DRAFT_COLUMNS).eq('user_id', me.id).order('created_at', { ascending: false }).limit(60),
    mova.from('mcp_audit').select<string, Call>('id,at,ai_app,tool,project_key,outcome,ms').eq('user_id', me.id).order('id', { ascending: false }).limit(30),
    mova.auth.oauth.listGrants(),
  ])
  if (drafts.error || calls.error) throw new Error('could not load')
  const names = await namesFor(mova, drafts.data, me.isClient)
  const items = drafts.data.map((draft) => ({ draft, description: describe(draft, names) }))
  return {
    me,
    waiting: items.filter((i) => stateOf(i.draft) === 'pending'),
    decided: items.filter((i) => stateOf(i.draft) !== 'pending').slice(0, 10),
    calls: calls.data,
    // Only for showing names. Without it the page still works.
    apps: new Map((grants.data ?? []).map((g) => [g.client.id, g.client.name])),
  }
}

export function Approvals({ settings, timeZone }: { settings: Settings; timeZone: string }) {
  const [mova, setMova] = useState<Mova>()
  const [view, setView] = useState<View>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>()

  async function signedIn(signedInMova: Mova) {
    try {
      const { data } = await signedInMova.auth.getUser()
      if (!data.user) return PROBLEM
      const { data: profile } = await signedInMova.from('profiles').select('role').eq('id', data.user.id).maybeSingle()
      if (!profile) return 'This account has no MOVA profile.'
      setView(await load(signedInMova, { id: data.user.id, isClient: profile.role === 'CLIENT' }))
      setMova(signedInMova)
    } catch {
      return PROBLEM
    }
  }

  /** Runs a job, updates the list, and only then says what happened, so the message and the list always agree. */
  async function run(job?: (db: Mova) => Promise<Message>) {
    if (!mova || !view) return
    setBusy(true)
    setMessage(undefined)
    const said = await job?.(mova)
    try {
      setView(await load(mova, view.me))
      setMessage(said)
    } catch {
      setMessage({ text: `${said?.text ?? ''} The list could not be updated. Reload the page to see where things stand.`.trim(), bad: true })
    }
    setBusy(false)
  }

  const decide = ({ draft, description }: Item, approve: boolean) =>
    run(async (db) => {
      const { data, error } = await db.rpc('mcp_decide', { p_action: draft.id, p_approve: approve })
      if (!error) return { text: approve ? `Done: ${data}.` : `Rejected: ${description.title}. Nothing changed.` }
      // P0001 messages are written for people, by MOVA's rules or ours. 42501 means MOVA does not allow it.
      if (error.code === 'P0001') return { text: `Nothing changed. ${error.message}`, bad: true }
      if (error.code === '42501') return { text: 'Nothing changed. Your account may not do this in MOVA.', bad: true }
      if (error.code) return { text: 'Nothing changed. MOVA did not accept this draft. Reject it and ask your AI app for a new one.', bad: true }
      return { text: 'MOVA could not be reached. Check below whether the draft is still waiting.', bad: true }
    })

  if (!view) {
    return (
      <SignIn settings={settings} title="Approve or reject drafts" onDone={signedIn}>
        <p>Your AI apps can only draft changes. Sign in to MOVA to read them and decide.</p>
      </SignIn>
    )
  }
  const appName = (id: string | null) => (id ? (view.apps.get(id) ?? 'A disconnected app') : 'Test sign-in')
  const when = (iso: string) => localTime(iso, timeZone)

  return (
    <div className="wide">
      <h1>{view.waiting.length ? `Waiting for you (${view.waiting.length})` : 'Nothing is waiting for you'}</h1>
      <p>Nothing changes in MOVA until you press Approve. Times are in {timeZone}.</p>
      <p role="status" className={message?.bad ? 'error' : 'done'}>{message?.text}</p>

      {view.waiting.map((item) => {
        const { draft, description } = item
        return (
          <article key={draft.id} className="draft" aria-labelledby={`draft-${draft.id}`}>
            <h2 id={`draft-${draft.id}`}>{description.title}</h2>
            <small>Drafted by {appName(draft.ai_app)}, {when(draft.created_at)}. Expires {when(draft.expires_at)}.</small>
            <dl>
              {description.lines.map((line) => (
                <div key={line.label}>
                  <dt>{line.label}</dt>
                  <dd>{line.was !== undefined && <><del>{line.was}</del> <span aria-hidden="true">→</span> </>}{line.value}</dd>
                </div>
              ))}
            </dl>
            {description.notes.map((note) => <p key={note} className="note">{note}</p>)}
            {!description.clear && <p className="error">Part of this draft can’t be shown, so it can only be rejected.</p>}
            <div className="choices">
              <button className="plain" disabled={busy} aria-label={`Reject: ${description.title}`} onClick={() => decide(item, false)}>Reject</button>
              <button disabled={busy || !description.clear} aria-label={`Approve: ${description.title}`} onClick={() => decide(item, true)}>Approve</button>
            </div>
          </article>
        )
      })}
      <button className="plain" disabled={busy} onClick={() => run()}>Check for new drafts</button>

      {view.decided.length > 0 && (
        <>
          <h2>Earlier drafts</h2>
          <ul className="rows">
            {view.decided.map(({ draft, description }) => (
              <li key={draft.id}>
                <span>{description.title}{draft.result && <small>{draft.result}</small>}</span>
                <small>{STATES[stateOf(draft)]}</small>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>What your AI apps asked</h2>
      {view.calls.length === 0 && <p>Nothing yet.</p>}
      <ul className="rows">
        {view.calls.map((call) => (
          <li key={call.id}>
            <span><code>{call.tool}</code> {call.project_key}<small>{appName(call.ai_app)}, {when(call.at)}</small></span>
            <small>{OUTCOMES[call.outcome]}, {call.ms} ms</small>
          </li>
        ))}
      </ul>
      <p><a href="/apps">See or disconnect your apps</a></p>
    </div>
  )
}
