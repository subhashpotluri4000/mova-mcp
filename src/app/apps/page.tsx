import { settings } from '../../lib/env'
import { ConnectedApps } from './connected-apps'

export const metadata = { title: 'Connected AI apps · MOVA' }
export const dynamic = 'force-dynamic'

export default function Page() {
  const { url, key } = settings()
  return <ConnectedApps settings={{ url, publicKey: key }} />
}
