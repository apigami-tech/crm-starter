import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { ActionInput, ActionOutput } from '@/shared/actions'
import { emailSchema } from '@/shared/email'
import {
  HISTORY_ADDRESSES_PER_TASK, MESSAGE_EXCERPT_MAX_LENGTH, MESSAGE_HTML_MAX_LENGTH, MESSAGE_TEXT_MAX_LENGTH, type Message,
} from '@/shared/messages'
import type { Database } from './database'
import type { AppEnvironment } from './environment'
import {
  addTasks, getMailMessage, listMailMessages, MAIL_APP_ID, mailMessageReferenceSchema, sendMail, type MailMessage,
} from './mail-app'
import { ActionError, inputOf } from './validation'

// The mails exchanged with the contacts, copied from the members' mailboxes. Two ways in, one function that
// writes (storeMailMessage): an event of Mails et agenda for a mail that arrives, the history for the past.
export const messageRoutes = new Hono<AppEnvironment>()

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Text read out of HTML source, with its numeric entities and the few named ones mail programs write. */
export const decodeHtmlEntities = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
  if (code[0] !== '#') return HTML_ENTITIES[code.toLowerCase()] ?? entity
  const codePoint = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
  return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
})

// What is searched and answered to an AI. It is never shown as HTML, so tags are dropped by pattern, with no
// parser: a tag this misses is displayed as the text it is.
const textOfHtml = (html: string) => decodeHtmlEntities(
  html
    .replace(/<(style|script|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\b[^>]*>|<\/(p|div|tr|li|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ''),
).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

// Header names vary in case from one mailbox to another (Message-ID, Message-Id).
const headerOf = (mail: MailMessage, lowercasedName: string) => (
  mail.headers?.find((header) => header.name.toLowerCase() === lowercasedName)?.value.trim() || null
)

const firstMessageIdOf = (headerValue: string | null) => headerValue?.match(/<[^<>\s]+>/)?.[0] ?? null

const ADDRESS_ROLES = ['from', 'to', 'cc', 'bcc'] as const

// A member's own address, given to a contact, is not one to keep mails for: it names every mail of that
// member's mailbox, which would all be copied for the team. A mailbox no longer read copies nothing.
const IS_OUTSIDE_THE_TEAM = `
  contact_emails.email not in (select email from member_mailboxes where status = 'active')
  and contact_emails.email not in (select email from people)`

/** What reads and sends in a member's mailbox: its connection here, its grant in Mails et agenda. */
type MailboxGrant = { connection_id: string; grant_id: string }

/**
 * Writes one mail read from a mailbox: the message once for the team, by its Message-ID, and the copy of that
 * mailbox. Answers the message's id, or null for a draft and for a mail that touches no address of a contact
 * outside the team, of which nothing is kept. Storing the same mail again changes nothing.
 */
export const storeMailMessage = async (database: Database, mailbox: MailboxGrant, mail: MailMessage) => {
  if (mail.folders?.some((folder) => /^drafts?$/i.test(folder))) return null
  const addresses = ADDRESS_ROLES.flatMap((role) => mail[role].flatMap((participant) => {
    const email = emailSchema.safeParse(participant.email)
    return email.success ? [{ role, email: email.data, name: participant.name?.trim() || null }] : []
  }))
  const knownAddress = await database.prepare(
    `select email from contact_emails where email in (select value from json_each(?1)) and ${IS_OUTSIDE_THE_TEAM} limit 1`,
  ).bind(JSON.stringify(addresses.map((address) => address.email))).first()
  if (!knownAddress) return null

  // The same in every mailbox that holds the mail, which neither its id nor its thread id there is.
  const messageKey = headerOf(mail, 'message-id') ?? `mailbox:${mailbox.grant_id}:${mail.id}`
  const threadKey = firstMessageIdOf(headerOf(mail, 'references')) ?? firstMessageIdOf(headerOf(mail, 'in-reply-to')) ?? messageKey
  const subject = mail.subject ?? ''
  const body = mail.body ?? ''
  // A closing tag or a tag that never closes: plain text often quotes "Ana <ana@contoso.com>", which is neither.
  const isHtml = /<\/[a-z][a-z0-9]*\s*>|<(br|hr|img|meta)\b/i.test(body)
  const bodyText = ((isHtml ? textOfHtml(body) : body.trim()) || (mail.snippet ?? '')).slice(0, MESSAGE_TEXT_MAX_LENGTH)

  // Each statement finds the message by its key, so that a mail already stored from another mailbox only
  // gains this copy: the first mailbox to bring a mail decides its subject, date and body.
  const results = await database.batch<{ id: number }>([
    database.prepare(
      `insert into messages (message_key, thread_key, subject, sent_at, body_text, body_html, created_at)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       on conflict (message_key) do nothing`,
    ).bind(
      messageKey, threadKey, subject, new Date(mail.date * 1000).toISOString(), bodyText,
      isHtml && body.length <= MESSAGE_HTML_MAX_LENGTH ? body : null, new Date().toISOString(),
    ),
    database.prepare(
      `insert or ignore into message_addresses (message_id, role, email, name)
       select (select id from messages where message_key = ?1),
         json_extract(value, '$.role'), json_extract(value, '$.email'), json_extract(value, '$.name')
       from json_each(?2)`,
    ).bind(messageKey, JSON.stringify(addresses)),
    database.prepare(
      `insert into messages_search (rowid, title, body)
       select id, ?2, ?3 from messages
       where message_key = ?1 and not exists (select 1 from messages_search where rowid = messages.id)`,
    ).bind(messageKey, subject, bodyText),
    database.prepare(
      `insert into message_copies (message_id, connection_id, mailbox_message_id)
       select id, ?2, ?3 from messages where message_key = ?1
       on conflict (message_id, connection_id) do update set mailbox_message_id = excluded.mailbox_message_id`,
    ).bind(messageKey, mailbox.connection_id, mail.id),
    database.prepare('select id from messages where message_key = ?1').bind(messageKey),
  ])
  return results[4].results[0].id
}

type MessageRow = {
  id: number
  thread_key: string
  subject: string
  sent_at: string
  body_text: string
  body_html: string | null
  can_reply: number
  addresses_json: string
}

// ?1 is always the person calling: `can_reply` is theirs alone.
const MESSAGE_COLUMNS = `
  messages.id, messages.thread_key, messages.subject, messages.sent_at, messages.body_text, messages.body_html,
  exists (
    select 1 from message_copies
    join member_mailboxes on member_mailboxes.connection_id = message_copies.connection_id
    where message_copies.message_id = messages.id and member_mailboxes.person_id = ?1 and member_mailboxes.status = 'active'
  ) as can_reply,
  (select json_group_array(json_object('role', role, 'email', email, 'name', name))
   from message_addresses where message_id = messages.id) as addresses_json`

const messageOfRow = (row: MessageRow): Message => {
  const addresses: { role: string; email: string; name: string | null }[] = JSON.parse(row.addresses_json)
  const participantsOf = (role: string) => addresses.filter((address) => address.role === role).map(({ email, name }) => ({ email, name }))
  return {
    id: row.id,
    thread_key: row.thread_key,
    subject: row.subject,
    // A mail without a readable sender is still shown.
    from: participantsOf('from')[0] ?? { email: '', name: null },
    to: participantsOf('to'),
    cc: participantsOf('cc'),
    sent_at: row.sent_at,
    body_excerpt: row.body_text.slice(0, MESSAGE_EXCERPT_MAX_LENGTH),
    has_html: row.body_html !== null,
    can_reply: row.can_reply === 1,
  }
}

/** What the text of a mail may weigh as JSON in a tool's answer, the rest of the 64 KiB left to its other fields. */
const TOOL_TEXT_MAX_BYTES = 56_000

const findMessageRow = (database: Database, callerPersonId: number, messageId: number) => (
  database.prepare(`select ${MESSAGE_COLUMNS} from messages where messages.id = ?2`).bind(callerPersonId, messageId).first<MessageRow>()
)

// The place of the last conversation of a page: the instant of its latest mail, then its key.
const threadCursorSchema = z.tuple([z.string(), z.string()])

const threadCursorOf = (cursorText: string) => {
  try {
    return threadCursorSchema.parse(JSON.parse(cursorText))
  } catch {
    throw new ActionError(400, 'This cursor is not one a previous page answered.')
  }
}

messageRoutes.post('/api/contact/list_messages', async (c) => {
  const input = await inputOf(c, 'contact.list_messages')
  const contact = await c.env.DB.prepare('select id from contacts where id = ?1 and deleted_at is null').bind(input.contact_id).first()
  if (!contact) throw new ActionError(404, 'No such contact.')
  const cursor = input.cursor === undefined ? null : threadCursorOf(input.cursor)

  // A conversation is listed for a contact as soon as one of its mails names one of the contact's addresses,
  // and dated by its latest mail, whoever that one names. One row more than the page tells whether another follows.
  const { results: threads } = await c.env.DB.prepare(
    `select thread_key, latest_sent_at from (
       select messages.thread_key,
         (select max(sent_at) from messages as thread_messages where thread_messages.thread_key = messages.thread_key) as latest_sent_at
       from contact_emails
       join message_addresses on message_addresses.email = contact_emails.email
       join messages on messages.id = message_addresses.message_id
       where contact_emails.contact_id = ?1
       group by messages.thread_key
     )
     where ?3 is null or (latest_sent_at, thread_key) < (?3, ?4)
     order by latest_sent_at desc, thread_key desc
     limit ?2`,
  ).bind(input.contact_id, input.limit + 1, cursor?.[0] ?? null, cursor?.[1] ?? null).all<{ thread_key: string; latest_sent_at: string }>()
  const page = threads.slice(0, input.limit)

  const { results: rows } = await c.env.DB.prepare(
    `select ${MESSAGE_COLUMNS} from messages
     where messages.thread_key in (select value from json_each(?2))
     order by messages.sent_at, messages.id`,
  ).bind(c.var.person.id, JSON.stringify(page.map((thread) => thread.thread_key))).all<MessageRow>()
  const messages = rows.map(messageOfRow)

  const { results: contactEmails } = await c.env.DB.prepare(
    `select email, case
       when not (${IS_OUTSIDE_THE_TEAM}) then 'team_address'
       when history_queued_at is null then 'pending'
       else 'queued'
     end as history
     from contact_emails where contact_id = ?1 order by rowid`,
  ).bind(input.contact_id).all<ActionOutput<'contact.list_messages'>['contact_emails'][number]>()

  const lastThread = page.at(-1)
  return c.json({
    threads: page.map(({ thread_key }) => ({ thread_key, messages: messages.filter((message) => message.thread_key === thread_key) })),
    contact_emails: contactEmails,
    next_cursor: threads.length > input.limit && lastThread ? JSON.stringify([lastThread.latest_sent_at, lastThread.thread_key]) : null,
  } satisfies ActionOutput<'contact.list_messages'>)
})

messageRoutes.post('/api/message/get', async (c) => {
  const input = await inputOf(c, 'message.get')
  const row = await findMessageRow(c.env.DB, c.var.person.id, input.id)
  if (!row) throw new ActionError(404, 'No such message.')
  // Without its HTML the answer is a tool's, refused past 64 KiB counted in bytes: 50,000 characters of a
  // non-Latin script weigh up to three times that, so their end is cut. The page gets the text whole.
  let bodyText = row.body_text
  while (!input.include_html && new TextEncoder().encode(JSON.stringify(bodyText)).length > TOOL_TEXT_MAX_BYTES) {
    bodyText = bodyText.slice(0, Math.floor(bodyText.length * 0.9))
  }
  return c.json({
    message: { ...messageOfRow(row), body_text: bodyText, body_html: input.include_html ? row.body_html : null },
  } satisfies ActionOutput<'message.get'>)
})

// The answer of a sending carries no header: the mail is read again like any other, then stored the same way.
// The mail has left: a failure from here on must not answer one, or the person would send it a second time.
const storeSentMail = async (c: Context<AppEnvironment>, mailbox: MailboxGrant, mailboxMessageId: string) => {
  try {
    const mail = await getMailMessage(mailbox.grant_id, mailboxMessageId)
    const storedMessageId = mail && await storeMailMessage(c.env.DB, mailbox, mail)
    const storedRow = storedMessageId ? await findMessageRow(c.env.DB, c.var.person.id, storedMessageId) : null
    return storedRow && messageOfRow(storedRow)
  } catch (error) {
    console.error('the mail was sent but could not be read back', error)
    return null
  }
}

messageRoutes.post('/api/message/reply', async (c) => {
  const input = await inputOf(c, 'message.reply')
  const row = await findMessageRow(c.env.DB, c.var.person.id, input.message_id)
  if (!row) throw new ActionError(404, 'No such message.')
  const message = messageOfRow(row)
  // A reply leaves from the caller's own copy of the mail: that is what keeps it in the conversation there.
  const copy = await c.env.DB.prepare(
    `select message_copies.mailbox_message_id, member_mailboxes.connection_id, member_mailboxes.grant_id, member_mailboxes.email
     from message_copies
     join member_mailboxes on member_mailboxes.connection_id = message_copies.connection_id
     where message_copies.message_id = ?1 and member_mailboxes.person_id = ?2 and member_mailboxes.status = 'active'
     order by member_mailboxes.connection_id limit 1`,
  ).bind(message.id, c.var.person.id).first<{ mailbox_message_id: string; connection_id: string; grant_id: string; email: string }>()
  const noMailbox = new ActionError(409, 'You hold this mail in no active mailbox of yours: the person who received it can reply.')
  if (!copy) throw noMailbox

  // Replying to a mail one wrote oneself goes on writing to the same people.
  const recipients = (message.from.email === copy.email ? message.to : [message.from]).filter((recipient) => recipient.email !== '')
  if (recipients.length === 0) throw new ActionError(409, 'This mail names nobody to reply to.')
  const sentMail = await sendMail(copy.grant_id, input.idempotency_key, {
    to: recipients,
    subject: /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`,
    body: input.body,
    reply_to_message_id: copy.mailbox_message_id,
  })
  if (!sentMail) throw noMailbox
  return c.json({ message: await storeSentMail(c, copy, sentMail.id) } satisfies ActionOutput<'message.reply'>)
})

messageRoutes.post('/api/message/send', async (c) => {
  const input = await inputOf(c, 'message.send')
  // Neither is taken from the page's word: the address is one of this contact, the mailbox one of the caller.
  // A team member's address is refused too: no mail to it is kept, so the sheet would never show this one.
  const recipient = await c.env.DB.prepare(
    `select contacts.name from contact_emails join contacts on contacts.id = contact_emails.contact_id
     where contact_emails.contact_id = ?1 and contact_emails.email = ?2 and contacts.deleted_at is null and ${IS_OUTSIDE_THE_TEAM}`,
  ).bind(input.contact_id, input.to).first<{ name: string }>()
  if (!recipient) throw new ActionError(400, 'This is not an address of this contact outside the team.')
  const mailbox = await c.env.DB.prepare(
    `select connection_id, grant_id from member_mailboxes where connection_id = ?1 and person_id = ?2 and status = 'active'`,
  ).bind(input.connection_id, c.var.person.id).first<MailboxGrant>()
  const noMailbox = new ActionError(409, 'This is not an active mailbox of yours: attach one on the Connectors page.')
  if (!mailbox) throw noMailbox

  const sentMail = await sendMail(mailbox.grant_id, input.idempotency_key, {
    to: [{ email: input.to, name: recipient.name }], subject: input.subject, body: input.body,
  })
  if (!sentMail) throw noMailbox
  return c.json({ message: await storeSentMail(c, mailbox, sentMail.id) } satisfies ActionOutput<'message.send'>)
})

messageRoutes.post('/api/internal/receive_message_event', async (c) => {
  const event = await inputOf(c, 'internal.receive_message_event')
  const ignored = () => c.json({ outcome: 'ignored' } satisfies ActionOutput<'internal.receive_message_event'>)
  // Another connector under the hub emits message.* too, for what is not a mail.
  if (event.app_id !== MAIL_APP_ID) return ignored()
  const reference = mailMessageReferenceSchema.safeParse(event.data)
  if (!reference.success) return ignored()
  const person = await c.env.DB.prepare('select id from people where user_ref = ?1').bind(event.user_ref).first()
  if (!person || !event.user_ref) return ignored()

  // The run of an event serves nobody, so it cannot read the mail: a task run for the person of the event does.
  const payload: ActionInput<'internal.sync_message'> = { grant_id: reference.data.grant_id, message_id: reference.data.id }
  await addTasks(c, 'incoming_messages', [{ id: `message:${payload.grant_id}:${payload.message_id}`, user_ref: event.user_ref, payload }])
  return c.json({ outcome: 'queued' } satisfies ActionOutput<'internal.receive_message_event'>)
})

// The mailbox a task reads, which must be one of the member the task runs for.
const findTaskMailbox = (c: Context<AppEnvironment>, grantId: string) => (
  c.env.DB.prepare(
    `select member_mailboxes.connection_id, member_mailboxes.grant_id
     from member_mailboxes join people on people.id = member_mailboxes.person_id
     where member_mailboxes.grant_id = ?1 and people.user_ref = ?2`,
  ).bind(grantId, c.var.runUserRef).first<{ connection_id: string; grant_id: string }>()
)

messageRoutes.post('/api/internal/sync_message', async (c) => {
  const input = await inputOf(c, 'internal.sync_message')
  const ignored = () => c.json({ outcome: 'ignored' } satisfies ActionOutput<'internal.sync_message'>)
  // A mailbox not known yet is not an error: once listed, its history brings this mail.
  const mailbox = await findTaskMailbox(c, input.grant_id)
  if (!mailbox) return ignored()
  const mail = await getMailMessage(mailbox.grant_id, input.message_id)
  const storedMessageId = mail && await storeMailMessage(c.env.DB, mailbox, mail)
  return storedMessageId ? c.json({ outcome: 'stored' } satisfies ActionOutput<'internal.sync_message'>) : ignored()
})

type HistoryMailboxRow = { connection_id: string; grant_id: string; history_queued_at: string | null; user_ref: string }

messageRoutes.post('/api/internal/queue_history', async (c) => {
  await inputOf(c, 'internal.queue_history')
  const [{ results: unqueuedAddresses }, { results: allAddresses }, { results: mailboxes }] = await Promise.all([
    c.env.DB.prepare(`select email from contact_emails where history_queued_at is null and ${IS_OUTSIDE_THE_TEAM} order by email`)
      .all<{ email: string }>(),
    c.env.DB.prepare(`select email from contact_emails where ${IS_OUTSIDE_THE_TEAM} order by email`).all<{ email: string }>(),
    c.env.DB.prepare(
      `select member_mailboxes.connection_id, member_mailboxes.grant_id, member_mailboxes.history_queued_at, people.user_ref
       from member_mailboxes join people on people.id = member_mailboxes.person_id
       where member_mailboxes.status = 'active' and people.user_ref is not null`,
    ).all<HistoryMailboxRow>(),
  ])

  // A mailbox never queued reads every address; one already queued, only the addresses added since.
  const tasks = mailboxes.flatMap((mailbox) => {
    const emails = (mailbox.history_queued_at === null ? allAddresses : unqueuedAddresses).map((address) => address.email)
    const mailboxTasks = []
    for (let start = 0; start < emails.length; start += HISTORY_ADDRESSES_PER_TASK) {
      const payload: ActionInput<'internal.sync_history'> = {
        grant_id: mailbox.grant_id,
        emails: emails.slice(start, start + HISTORY_ADDRESSES_PER_TASK),
      }
      mailboxTasks.push({ id: `history:${mailbox.connection_id}:${payload.emails[0]}`, user_ref: mailbox.user_ref, payload })
    }
    return mailboxTasks
  })
  if (tasks.length > 0) await addTasks(c, 'message_history', tasks)

  // Marked after the tasks are queued, and by the lists just read: a run that stops in between queues the
  // same task ids again, and what was added meanwhile waits for the next run.
  const now = new Date().toISOString()
  await c.env.DB.batch([
    c.env.DB.prepare('update contact_emails set history_queued_at = ?1 where email in (select value from json_each(?2))')
      .bind(now, JSON.stringify(unqueuedAddresses.map((address) => address.email))),
    c.env.DB.prepare(
      'update member_mailboxes set history_queued_at = ?1 where history_queued_at is null and connection_id in (select value from json_each(?2))',
    ).bind(now, JSON.stringify(mailboxes.map((mailbox) => mailbox.connection_id))),
  ])
  return c.json({ queued_task_count: tasks.length } satisfies ActionOutput<'internal.queue_history'>)
})

/** How long a history task waits for a mailbox Mails et agenda is still reading, in seconds. */
const INCOMPLETE_INDEX_RETRY_SECONDS = 1800

messageRoutes.post('/api/internal/sync_history', async (c) => {
  const input = await inputOf(c, 'internal.sync_history')
  const mailbox = await findTaskMailbox(c, input.grant_id)
  if (!mailbox) return c.json({ stored_count: 0 } satisfies ActionOutput<'internal.sync_history'>)

  const page = await listMailMessages(mailbox.grant_id, input.emails, input.page_token)
  let storedCount = 0
  for (const mail of page.messages) {
    if (await storeMailMessage(c.env.DB, mailbox, mail) !== null) storedCount += 1
  }
  const output: ActionOutput<'internal.sync_history'> = { stored_count: storedCount }

  // One page per run: Apigami runs the task again with the next page as its payload, so a run that stops
  // loses one page at most, read again without a duplicate.
  if (page.nextPageToken !== null) {
    const nextPayload: ActionInput<'internal.sync_history'> = { ...input, page_token: page.nextPageToken }
    return c.json(output, 200, { 'X-Apigami-Continue': JSON.stringify(nextPayload) })
  }
  // 503 with Retry-After runs the same payload again later, without counting a failure.
  if (!page.isIndexComplete) return c.json(output, 503, { 'Retry-After': String(INCOMPLETE_INDEX_RETRY_SECONDS) })
  return c.json(output)
})

/**
 * The statements of the daily purge that erase the mails no mailbox of the team holds any more, and those no
 * address of a contact outside the team touches any more. To batch after the deletions that cascade to them.
 */
export const unlinkedMessageDeletionsOf = (database: Database) => {
  const isUnlinkedMessage = `
    not exists (select 1 from message_copies where message_id = messages.id)
    or not exists (
      select 1 from message_addresses join contact_emails on contact_emails.email = message_addresses.email
      where message_addresses.message_id = messages.id and ${IS_OUTSIDE_THE_TEAM}
    )`
  // The search rows go first, while the messages still say which ones.
  return [
    database.prepare(`delete from messages_search where rowid in (select id from messages where ${isUnlinkedMessage})`),
    database.prepare(`delete from messages where ${isUnlinkedMessage} returning id`),
  ]
}
