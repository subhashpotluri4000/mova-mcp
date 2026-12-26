import { localTime } from './dates'
import type { Person } from './access'
import { STAGE_OF, type Status } from './tasks'

export const ACTIVITY_COLUMNS = 'actor_id,text,task_key,kind,to_status,detail,at,actor:profiles!activity_actor_id_fkey(name)'
export type ActivityRow = {
  actor_id: string | null
  text: string
  task_key: string | null
  kind: string | null
  to_status: Status | null
  detail: string | null
  at: string
  actor: { name: string } | null
}

/** People the reader may not see come back empty from the database. MOVA calls them "Project team" for clients. */
export const personName = (me: Person, id: string | null, person: { name: string } | null) =>
  id === me.id ? 'You' : (person?.name ?? (me.isClient ? 'Project team' : 'Someone'))

/**
 * One history entry. The stored text can name internal statuses ("moved to Code Review"), so for clients it is
 * put into the same client wording MOVA's portal uses, and only text written for clients is passed on.
 */
export function showActivity(a: ActivityRow, me: Person, timeZone: string) {
  const entry = { when: localTime(a.at, timeZone), task: a.task_key, who: personName(me, a.actor_id, a.actor) }
  if (!me.isClient) return { ...entry, what: a.text, note: a.detail }
  switch (a.kind) {
    case 'MILESTONE':
      return { ...entry, who: 'Milestone', what: a.text }
    case 'UPDATE':
      return { ...entry, what: 'shared a project update', note: a.text }
    case 'APPROVED':
      return { ...entry, what: 'approved this' }
    case 'CHANGES_REQUESTED':
      return { ...entry, what: 'requested changes', note: a.detail }
  }
  return { ...entry, what: a.to_status ? `moved this to ${STAGE_OF[a.to_status]}` : 'updated this' }
}
