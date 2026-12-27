import { BackToMova } from '../components/back-to-mova'

const MOVA = 'https://mova-one-omega.vercel.app/'

export default function Home() {
  return (
    <>
      <BackToMova mova={MOVA} />
      <h1>MOVA for AI apps</h1>
      <p>Ask Claude and other AI apps about your MOVA projects. They see only what you can see, and changes wait for your approval.</p>
      <h2>Connect</h2>
      <p>In your AI app, add a custom connector with this site’s address followed by <code>/api/mcp</code>.</p>
      <p><a href="/approvals">Approve drafts</a> · <a href="/apps">See or disconnect your apps</a> · <a href={MOVA}>Open MOVA</a></p>
    </>
  )
}
