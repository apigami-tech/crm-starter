import { Hono } from 'hono'
import { z } from 'zod'
import type { ActionOutput, ValidatedActionInput } from '@/shared/actions'
import { CONTACT_SORT_KEYS, DELETED_CONTACT_RETENTION_DAYS, NEW_CONTACT_FIELDS, type Contact } from '@/shared/contacts'
import type { Database } from './database'
import type { AppEnvironment } from './environment'
import { unlinkedMessageDeletionsOf } from './messages'
import { matchExpressionOf } from './search'
import { ActionError, inputOf } from './validation'

export const contactRoutes = new Hono<AppEnvironment>()

// A row names its columns as the contact names its fields, but for the addresses: they come as one JSON
// array, in the order they were written.
type ContactRow = Omit<Contact, 'emails'> & { emails_json: string }

const CONTACT_COLUMNS = `
  contacts.id, contacts.name, contacts.phone, contacts.notes, contacts.status, contacts.owner_person_id,
  (select coalesce(people.name, people.email) from people where people.id = contacts.owner_person_id) as owner_name,
  contacts.follow_up_on, contacts.created_at, contacts.updated_at,
  (select json_group_array(email) from (
    select email from contact_emails where contact_id = contacts.id order by rowid
  )) as emails_json`

const contactOfRow = <Row extends { emails_json: string }>({ emails_json, ...row }: Row) => (
  { ...row, emails: JSON.parse(emails_json) as string[] }
)

/** The contact as the actions answer it, or null when there is none or it is deleted. */
const findContact = async (database: Database, contactId: number) => {
  const row = await database.prepare(
    `select ${CONTACT_COLUMNS} from contacts where contacts.id = ?1 and contacts.deleted_at is null`,
  ).bind(contactId).first<ContactRow>()
  return row ? contactOfRow(row) : null
}

// The key of the sort by name: SQLite compares bytes, and would list Émile after Zoé.
const nameSortOf = (name: string) => name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

// What the search finds of a contact besides its name. A field that becomes searchable is added here.
const searchBodyOf = (contact: Pick<Contact, 'emails' | 'phone' | 'notes'>) => (
  [...contact.emails, contact.phone, contact.notes].filter((text) => text !== null).join('\n')
)

const refuseUnknownOwner = async (database: Database, ownerPersonId: number | null) => {
  if (ownerPersonId === null) return
  const person = await database.prepare('select id from people where id = ?1').bind(ownerPersonId).first()
  if (!person) throw new ActionError(404, 'No such person to own the contact: they may have been removed from the team.')
}

/** Brings deleted contacts back and answers the ids it changed. Their row of contacts_search never left. */
const restoreContacts = async (database: Database, contactIds: number[]) => {
  const { results } = await database.prepare(
    `update contacts set deleted_at = null
     where id in (select value from json_each(?1)) and deleted_at is not null
     returning id`,
  ).bind(JSON.stringify(contactIds)).all<{ id: number }>()
  return results.map((row) => row.id)
}

// The filters of the list, of its total and of "select all" are this one condition, always bound to ?1, ?2
// and ?3 by contactFilterValuesOf: a filter left out is bound to null and matches every contact.
const CONTACT_FILTERS = `
  contacts.deleted_at is null
  and (?1 is null or contacts.status = ?1)
  and (?2 is null or contacts.owner_person_id = ?2)
  and (?3 is null or contacts.id in (select rowid from contacts_search where contacts_search match ?3))`

const contactFilterValuesOf = (filters: ValidatedActionInput<'contact.list_ids'>) => [
  filters.status ?? null,
  filters.owner_person_id ?? null,
  matchExpressionOf(filters.query ?? ''),
]

// What each sort orders by. A cursor needs a value on every row, so the contacts without a follow-up date
// sort as '', before every date.
const SORT_EXPRESSIONS: Record<(typeof CONTACT_SORT_KEYS)[number], string> = {
  created_at: 'contacts.created_at',
  name: 'contacts.name_sort',
  follow_up_on: "ifnull(contacts.follow_up_on, '')",
}

// A cursor is the place of the last contact of a page in the sort: its sorted value, then its id, which
// settles equal values. It holds whatever is created or deleted meanwhile, unlike a page number. It also carries
// the sort and filters it was answered under: replayed under others, it would point past the end of the list.
const cursorSchema = z.object({ after: z.tuple([z.string(), z.number().int()]), sort_and_filters: z.string() })

const sortAndFiltersOf = (input: ValidatedActionInput<'contact.list'>) => JSON.stringify([
  input.sort_by, input.sort_direction, input.query || null, input.status ?? null, input.owner_person_id ?? null,
])

/** The place a page starts after, or undefined for the first page. */
const cursorAfterOf = (input: ValidatedActionInput<'contact.list'>) => {
  if (input.cursor === undefined) return undefined
  let cursor: z.infer<typeof cursorSchema>
  try {
    cursor = cursorSchema.parse(JSON.parse(input.cursor))
  } catch {
    throw new ActionError(400, 'cursor is not a next_cursor this list answered: ask for the first page again, without cursor.')
  }
  if (cursor.sort_and_filters !== sortAndFiltersOf(input)) {
    throw new ActionError(400, 'cursor belongs to a page with another sort or other filters: send those again, or ask for the first page without cursor.')
  }
  return cursor.after
}

contactRoutes.post('/api/contact/list', async (c) => {
  const input = await inputOf(c, 'contact.list')
  const filterValues = contactFilterValuesOf(input)
  const sortExpression = SORT_EXPRESSIONS[input.sort_by]
  const [direction, isAfter] = input.sort_direction === 'desc' ? ['desc', '<'] : ['asc', '>']
  // The first page has no cursor, so neither this condition nor its two values.
  const cursorAfter = cursorAfterOf(input)
  const afterCursor = cursorAfter === undefined ? '' : `and (${sortExpression}, contacts.id) ${isAfter} (?5, ?6)`

  // One row more than the page tells whether another page follows.
  const [{ results: rows }, count] = await Promise.all([
    c.env.DB.prepare(
      `select ${CONTACT_COLUMNS}, ${sortExpression} as sort_value
       from contacts
       where ${CONTACT_FILTERS} ${afterCursor}
       order by ${sortExpression} ${direction}, contacts.id ${direction}
       limit ?4`,
    ).bind(...filterValues, input.limit + 1, ...(cursorAfter ?? [])).all<ContactRow & { sort_value: string }>(),
    c.env.DB.prepare(`select count(*) as total from contacts where ${CONTACT_FILTERS}`)
      .bind(...filterValues).first<{ total: number }>(),
  ])

  const page = rows.slice(0, input.limit)
  const lastRow = page.at(-1)
  return c.json({
    // A list answers no long text: the notes are read one contact at a time, with contact.get.
    contacts: page.map(({ sort_value, notes, ...row }) => contactOfRow(row)),
    next_cursor: rows.length > input.limit && lastRow
      ? JSON.stringify({ after: [lastRow.sort_value, lastRow.id], sort_and_filters: sortAndFiltersOf(input) })
      : null,
    total: count?.total ?? 0,
  } satisfies ActionOutput<'contact.list'>)
})

contactRoutes.post('/api/contact/list_ids', async (c) => {
  const input = await inputOf(c, 'contact.list_ids')
  const { results } = await c.env.DB.prepare(`select contacts.id from contacts where ${CONTACT_FILTERS} order by contacts.id`)
    .bind(...contactFilterValuesOf(input)).all<{ id: number }>()
  return c.json({ ids: results.map((row) => row.id) } satisfies ActionOutput<'contact.list_ids'>)
})

contactRoutes.post('/api/contact/get', async (c) => {
  const input = await inputOf(c, 'contact.get')
  const contact = await findContact(c.env.DB, input.id)
  if (!contact) throw new ActionError(404, 'No such contact.')
  return c.json({ contact } satisfies ActionOutput<'contact.get'>)
})

contactRoutes.post('/api/contact/create', async (c) => {
  const input = { ...NEW_CONTACT_FIELDS, ...await inputOf(c, 'contact.create') }
  await refuseUnknownOwner(c.env.DB, input.owner_person_id)
  const emails = [...new Set(input.emails)]
  const emailsJson = JSON.stringify(emails)
  const now = new Date().toISOString()

  // Find or create in one transaction, so that two creations of the same address at the same moment leave
  // one contact. The three insertions carry the same guard: they all happen, or none when an address is known.
  const [knownContact, createdContact] = await c.env.DB.batch<{ id: number }>([
    c.env.DB.prepare(
      `select contact_emails.contact_id as id
       from json_each(?1) join contact_emails on contact_emails.email = json_each.value
       order by json_each.key limit 1`,
    ).bind(emailsJson),
    c.env.DB.prepare(
      `insert into contacts (name, name_sort, phone, notes, status, owner_person_id, follow_up_on, created_at, updated_at)
       select ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9
       where not exists (select 1 from contact_emails where email in (select value from json_each(?1)))
       returning id`,
    ).bind(
      emailsJson, input.name, nameSortOf(input.name), input.phone, input.notes, input.status,
      input.owner_person_id, input.follow_up_on, now,
    ),
    c.env.DB.prepare(
      `insert into contacts_search (rowid, title, body)
       select last_insert_rowid(), ?2, ?3
       where not exists (select 1 from contact_emails where email in (select value from json_each(?1)))`,
    ).bind(emailsJson, input.name, searchBodyOf({ ...input, emails })),
    // Last, and read once in a subquery: each address inserted changes last_insert_rowid().
    c.env.DB.prepare(
      `insert into contact_emails (email, contact_id)
       select value, (select last_insert_rowid()) from json_each(?1)
       where not exists (select 1 from contact_emails where email in (select value from json_each(?1)))
       order by key`,
    ).bind(emailsJson),
  ])

  const createdContactId = createdContact.results[0]?.id
  const contactId = createdContactId ?? knownContact.results[0].id
  const restoredIds = createdContactId === undefined ? await restoreContacts(c.env.DB, [contactId]) : []
  const contact = await findContact(c.env.DB, contactId)
  if (!contact) throw new Error(`contact ${contactId} vanished while it was created`)
  return c.json({
    contact,
    outcome: createdContactId !== undefined ? 'created' : restoredIds.length > 0 ? 'restored' : 'found',
  } satisfies ActionOutput<'contact.create'>)
})

contactRoutes.post('/api/contact/update', async (c) => {
  const { id: contactId, ...sentFields } = await inputOf(c, 'contact.update')
  const currentContact = await findContact(c.env.DB, contactId)
  if (!currentContact) throw new ActionError(404, 'No such contact.')
  if (sentFields.owner_person_id !== undefined) await refuseUnknownOwner(c.env.DB, sentFields.owner_person_id)

  // The fields that were not sent keep the value just read. The name and the search row are derived from
  // several fields, which is why the contact is read and written whole instead of column by column.
  const contact = { ...currentContact, ...sentFields }
  const statements = [
    c.env.DB.prepare(
      `update contacts
       set name = ?2, name_sort = ?3, phone = ?4, notes = ?5, status = ?6, owner_person_id = ?7, follow_up_on = ?8,
         updated_at = ?9
       where id = ?1`,
    ).bind(
      contactId, contact.name, nameSortOf(contact.name), contact.phone, contact.notes, contact.status,
      contact.owner_person_id, contact.follow_up_on, new Date().toISOString(),
    ),
  ]

  if (sentFields.emails) {
    contact.emails = [...new Set(sentFields.emails)]
    const emailsJson = JSON.stringify(contact.emails)
    const otherOwner = await c.env.DB.prepare(
      `select contact_emails.email, contacts.name, contacts.deleted_at
       from contact_emails join contacts on contacts.id = contact_emails.contact_id
       where contact_emails.email in (select value from json_each(?1)) and contact_emails.contact_id <> ?2
       limit 1`,
    ).bind(emailsJson, contactId).first<{ email: string; name: string; deleted_at: string | null }>()
    if (otherOwner) {
      const owner = `${otherOwner.deleted_at === null ? 'the contact' : 'the deleted contact'} ${otherOwner.name}`
      throw new ActionError(409, `${otherOwner.email} already belongs to ${owner}.`)
    }
    // Every row is written again, so that the addresses keep the order they were sent in. An address that
    // stays keeps its history_queued_at: only a new one has the history of its mails queued.
    statements.push(
      c.env.DB.prepare(
        'delete from contact_emails where contact_id = ?1 and email not in (select value from json_each(?2))',
      ).bind(contactId, emailsJson),
      c.env.DB.prepare(
        `insert or replace into contact_emails (email, contact_id, history_queued_at)
         select value, ?1, (select history_queued_at from contact_emails where email = value) from json_each(?2) order by key`,
      ).bind(contactId, emailsJson),
    )
  }

  statements.push(
    c.env.DB.prepare('update contacts_search set title = ?2, body = ?3 where rowid = ?1')
      .bind(contactId, contact.name, searchBodyOf(contact)),
  )
  await c.env.DB.batch(statements)
  const updatedContact = await findContact(c.env.DB, contactId)
  if (!updatedContact) throw new ActionError(404, 'No such contact.')
  return c.json({ contact: updatedContact } satisfies ActionOutput<'contact.update'>)
})

contactRoutes.post('/api/contact/delete', async (c) => {
  const input = await inputOf(c, 'contact.delete')
  // A deleted contact keeps its addresses and its row of contacts_search: every read leaves it out instead.
  const { results } = await c.env.DB.prepare(
    `update contacts set deleted_at = ?2
     where id in (select value from json_each(?1)) and deleted_at is null
     returning id`,
  ).bind(JSON.stringify(input.ids), new Date().toISOString()).all<{ id: number }>()
  return c.json({ deleted_ids: results.map((row) => row.id) } satisfies ActionOutput<'contact.delete'>)
})

contactRoutes.post('/api/contact/restore', async (c) => {
  const input = await inputOf(c, 'contact.restore')
  return c.json({ restored_ids: await restoreContacts(c.env.DB, input.ids) } satisfies ActionOutput<'contact.restore'>)
})

contactRoutes.post('/api/internal/purge', async (c) => {
  await inputOf(c, 'internal.purge')
  const deletedBefore = new Date(Date.now() - DELETED_CONTACT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  // The search rows go first, while the contacts still say which ones; the addresses follow by cascade, then
  // the mails those addresses were the last to link.
  const [, purgedContacts, , purgedMessages] = await c.env.DB.batch<{ id: number }>([
    c.env.DB.prepare(
      'delete from contacts_search where rowid in (select id from contacts where deleted_at < ?1)',
    ).bind(deletedBefore),
    c.env.DB.prepare('delete from contacts where deleted_at < ?1 returning id').bind(deletedBefore),
    ...unlinkedMessageDeletionsOf(c.env.DB),
  ])
  return c.json({
    purged_contact_count: purgedContacts.results.length, purged_message_count: purgedMessages.results.length,
  } satisfies ActionOutput<'internal.purge'>)
})
