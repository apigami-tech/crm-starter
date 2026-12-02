import { Hono } from 'hono'
import type { ActionOutput } from '@/shared/actions'
import { SNIPPET_MATCH_END, SNIPPET_MATCH_START } from '@/shared/search'
import type { AppEnvironment } from './environment'
import { inputOf } from './validation'

export const searchRoutes = new Hono<AppEnvironment>()

/**
 * What a person typed, as an FTS5 expression: every word quoted, so that no character is read as syntax, and
 * starred, so that it matches as a prefix. Null when nothing is left to search, which MATCH refuses as an error.
 * Typed text never reaches MATCH any other way.
 */
export const matchExpressionOf = (typedText: string): string | null => {
  // A control character inside a quoted word ends the expression early: each one is read as a space.
  const words = typedText.replace(/\p{Cc}/gu, ' ').split(/\s+/).filter((word) => word !== '')
  if (words.length === 0) return null
  return words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(' ')
}

type ContactSearchRow = { contact_id: number; name: string; emails_json: string; snippet: string }
type MessageSearchRow = ActionOutput<'search.query'>['messages'][number]

searchRoutes.post('/api/search/query', async (c) => {
  const input = await inputOf(c, 'search.query')
  const matchExpression = matchExpressionOf(input.query)
  if (matchExpression === null) return c.json({ contacts: [], messages: [] } satisfies ActionOutput<'search.query'>)

  // bm25 weighs a word of the name ten times a word of the body. The snippet is cut from the body (column 1):
  // it carries no mark when only the name matched, and is empty for a contact with a name alone.
  const { results: contacts } = await c.env.DB.prepare(
    `select contacts.id as contact_id, contacts.name,
       (select json_group_array(email) from (
         select email from contact_emails where contact_id = contacts.id order by rowid
       )) as emails_json,
       snippet(contacts_search, 1, ?3, ?4, '…', 12) as snippet
     from contacts_search
     join contacts on contacts.id = contacts_search.rowid
     where contacts_search match ?1 and contacts.deleted_at is null
     order by bm25(contacts_search, 10.0, 1.0)
     limit ?2`,
  ).bind(matchExpression, input.limit, SNIPPET_MATCH_START, SNIPPET_MATCH_END).all<ContactSearchRow>()

  // The same rules on the mails: the subject weighs ten times the text. A mail is answered with one contact
  // it was exchanged with, the page opening that contact; one whose contacts are all deleted is left out.
  const { results: messages } = await c.env.DB.prepare(
    `select messages.id as message_id, contacts.id as contact_id, contacts.name as contact_name, messages.subject,
       messages.sent_at, snippet(messages_search, 1, ?3, ?4, '…', 12) as snippet
     from messages_search
     join messages on messages.id = messages_search.rowid
     join contacts on contacts.id = (
       select live_contacts.id
       from message_addresses
       join contact_emails on contact_emails.email = message_addresses.email
       join contacts as live_contacts on live_contacts.id = contact_emails.contact_id
       where message_addresses.message_id = messages.id and live_contacts.deleted_at is null
       order by live_contacts.id limit 1
     )
     where messages_search match ?1
     order by bm25(messages_search, 10.0, 1.0)
     limit ?2`,
  ).bind(matchExpression, input.limit, SNIPPET_MATCH_START, SNIPPET_MATCH_END).all<MessageSearchRow>()

  return c.json({
    contacts: contacts.map((row) => ({
      contact_id: row.contact_id,
      name: row.name,
      emails: JSON.parse(row.emails_json),
      snippet: row.snippet,
    })),
    messages,
  } satisfies ActionOutput<'search.query'>)
})
