import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { findProject, pageSize, projectKey, readOnly, Refusal, requireTeam, rows, runTool, type Person } from './access'
import { personName } from './activity'
import { localTime } from './dates'
import { settings } from './env'

type MessageRow = { sender_id: string; body: string; created_at: string; sender: { name: string } | null }

async function readChat(me: Person, f: { project: string; channel: 'internal' | 'updates'; limit: number; offset: number }) {
  if (f.channel === 'internal') requireTeam(me, 'Internal chats')
  const { timeZone } = settings()
  const project = await findProject(me.db, f.project)
  if (f.channel === 'updates' && project.type !== 'CLIENT_WORK') {
    throw new Refusal(`${f.project} is an internal project, so it has no updates channel.`)
  }
  const result = await me.db
    .from('messages')
    .select<string, MessageRow>('sender_id,body,created_at,sender:profiles!messages_sender_id_fkey(name)', { count: 'exact' })
    .eq('project_id', project.id)
    .eq('kind', f.channel)
    .order('created_at', { ascending: false })
    .order('id')
    .range(f.offset, f.offset + f.limit - 1)
  if (result.status === 416) throw new Refusal('There are no messages that far back. Use a smaller offset.')
  // Newest first from the database, so the latest page is right; shown oldest first, the way a chat reads.
  const messages = rows(result)
    .map((m) => ({ when: localTime(m.created_at, timeZone), from: personName(me, m.sender_id, m.sender), message: m.body }))
    .reverse()
  return { project: f.project, channel: f.channel, total: result.count, offset: f.offset, time_zone: timeZone, messages }
}

type NotificationRow = { type: string; title: string; body: string; read: boolean; created_at: string; project: { key: string } | null }

async function notifications(me: Person, f: { include_read: boolean; limit: number }) {
  const { timeZone } = settings()
  let query = me.db
    .from('notifications')
    .select<string, NotificationRow>('type,title,body,read,created_at,project:projects(key)', { count: 'exact' })
    // Row security already limits this to the person's own rows. Said again here so it never depends on one rule.
    .eq('user_id', me.id)
  if (!f.include_read) query = query.eq('read', false)
  const result = await query.order('created_at', { ascending: false }).order('id').limit(f.limit)
  return {
    total: result.count,
    time_zone: timeZone,
    notifications: rows(result).map((n) => ({
      when: localTime(n.created_at, timeZone),
      project: n.project?.key ?? null,
      type: n.type,
      title: n.title,
      body: n.body,
      read: n.read,
    })),
  }
}

export function registerInboxTools(server: McpServer) {
  server.registerTool(
    'read_chat',
    {
      title: 'Read project chat',
      description:
        'Latest messages in a project channel, oldest first. "updates" is shared with the client; "internal" is for the team only. Private direct messages are never available. Reading here does not mark anything as read.',
      inputSchema: z.strictObject({
        project: projectKey,
        channel: z.enum(['updates', 'internal']),
        limit: pageSize,
        offset: z.number().int().min(0).max(10_000).default(0).describe('Skip this many of the newest messages, to read further back.'),
      }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('read_chat', ctx.http?.authInfo, (me) => readChat(me, f)),
  )
  server.registerTool(
    'my_notifications',
    {
      title: 'My notifications',
      description: 'Your MOVA notifications, newest first. Only unread ones unless you ask for all. Does not mark them as read.',
      inputSchema: z.strictObject({ include_read: z.boolean().default(false), limit: pageSize }),
      annotations: readOnly,
    },
    (f, ctx) => runTool('my_notifications', ctx.http?.authInfo, (me) => notifications(me, f)),
  )
}
