import { settings } from '../../lib/env'
import { Approvals } from './approvals'

export const metadata = { title: 'Approvals · MOVA' }
export const dynamic = 'force-dynamic'

export default function Page() {
  const { url, key, timeZone } = settings()
  return <Approvals settings={{ url, publicKey: key }} timeZone={timeZone} />
}
