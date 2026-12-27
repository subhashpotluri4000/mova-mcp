import { settings } from '../../../lib/env'
import { Consent } from './consent'

export const metadata = { title: 'Connect an AI app to MOVA' }

/** Supabase sends people here (its "Authorization Path") when an AI app asks to connect. */
export default async function Page({ searchParams }: { searchParams: Promise<{ authorization_id?: string | string[] }> }) {
  const { authorization_id: requestId } = await searchParams
  if (typeof requestId !== 'string' || !/^[\w-]{1,200}$/.test(requestId)) {
    return (
      <>
        <h1>Start from your AI app</h1>
        <p>This page opens by itself when you connect MOVA in an app such as Claude. Go back there and press Connect.</p>
      </>
    )
  }
  const { url, key } = settings()
  return <Consent settings={{ url, publicKey: key }} requestId={requestId} />
}
