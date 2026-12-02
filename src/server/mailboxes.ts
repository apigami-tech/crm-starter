import { Hono } from 'hono'
import type { ActionOutput } from '@/shared/actions'
import { emailSchema } from '@/shared/email'
import type { Mailbox } from '@/shared/mailboxes'
import type { Database } from './database'
import type { AppEnvironment } from './environment'
import { listMailConnections, MAIL_APP_ID, mailConnectionSchema, type MailConnection } from './mail-app'
import { ActionError, inputOf } from './validation'

// The mailboxes each member attached in Mails et agenda, on the Connectors page. This app has no screen to
// attach one: it copies what the sub-app says, from its list when a member opens the CRM and from its events.
export const mailboxRoutes = new Hono<AppEnvironment>()

/**
 * Stores a connection of `personId` unless a newer state of it is known, and answers whether it was written.
 * A mailbox that becomes active again has its history queued again: it missed the mails of the meantime.
 * One that stops being active frees its address, whose history with the other mailboxes is queued.
 */
const saveMailbox = async (database: Database, personId: number, connection: MailConnection) => {
  const email = emailSchema.safeParse(connection.account.id)
  if (!email.success) return false
  const [, { results: saved }] = await database.batch([
    database.prepare(
      `update contact_emails set history_queued_at = null
       where ?2 <> 'active' and email in (
         select email from member_mailboxes where connection_id = ?1 and status = 'active' and connection_updated_at < ?3
       )`,
    ).bind(connection.id, connection.status, connection.updated_at),
    database.prepare(
      `insert into member_mailboxes (connection_id, person_id, grant_id, email, status, connection_updated_at)
       values (?1, ?2, ?3, ?4, ?5, ?6)
       on conflict (connection_id) do update set
         person_id = excluded.person_id, grant_id = excluded.grant_id, email = excluded.email, status = excluded.status,
         connection_updated_at = excluded.connection_updated_at,
         history_queued_at = case
           when excluded.status = 'active' and member_mailboxes.status <> 'active' then null
           else member_mailboxes.history_queued_at
         end
       where excluded.connection_updated_at > member_mailboxes.connection_updated_at
       returning connection_id`,
    ).bind(
      connection.id, personId, connection.extensions.nylas.grant_id, email.data, connection.status, connection.updated_at,
    ),
  ])
  return saved.length > 0
}

mailboxRoutes.post('/api/mailbox/list', async (c) => {
  await inputOf(c, 'mailbox.list')
  try {
    for (const connection of await listMailConnections()) await saveMailbox(c.env.DB, c.var.person.id, connection)
  } catch (error) {
    // A member who has not accepted Mails et agenda has no mailbox, which is an answer, not a failure.
    if (!(error instanceof ActionError && error.status === 403)) throw error
  }
  const { results } = await c.env.DB.prepare(
    'select connection_id, email, status from member_mailboxes where person_id = ?1 order by email, connection_id',
  ).bind(c.var.person.id).all<Mailbox>()
  return c.json({ mailboxes: results } satisfies ActionOutput<'mailbox.list'>)
})

mailboxRoutes.post('/api/internal/receive_connection_event', async (c) => {
  const event = await inputOf(c, 'internal.receive_connection_event')
  const ignored = () => c.json({ outcome: 'ignored' } satisfies ActionOutput<'internal.receive_connection_event'>)
  // Another connector under the hub emits connection.* too, with another data: the application decides.
  if (event.app_id !== MAIL_APP_ID) return ignored()
  const connection = mailConnectionSchema.safeParse(event.data)
  if (!connection.success) return ignored()
  // An event runs for nobody: its person is the one it names, known here once they have opened the CRM.
  const person = await c.env.DB.prepare('select id from people where user_ref = ?1').bind(event.user_ref).first<{ id: number }>()
  if (!person) return ignored()
  const isSaved = await saveMailbox(c.env.DB, person.id, connection.data)
  return isSaved ? c.json({ outcome: 'saved' } satisfies ActionOutput<'internal.receive_connection_event'>) : ignored()
})
