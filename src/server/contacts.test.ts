import { describe, expect, it } from 'vitest'
import { CONTACT_LIST_PAGE_SIZE } from '@/shared/contacts'
import type { Database } from './database'
import { callAction, createTestDatabase, cronCaller } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }

const createContact = async (database: Database, fields: { name: string; emails?: string[]; notes?: string }) => {
  const { body } = await callAction(database, ana, 'contact.create', fields)
  return body.contact
}

const namesOf = (body: { contacts: { name: string }[] }) => body.contacts.map((contact) => contact.name)

describe('contact.create', () => {
  it('creates a contact with its defaults and its addresses in canonical form', async () => {
    const database = createTestDatabase()
    const { status, body } = await callAction(database, ana, 'contact.create', {
      name: '  Émile Durand ',
      emails: [' Emile@Contoso.com ', 'emile.durand@fabrikam.com', 'emile@contoso.com'],
    })
    expect(status).toBe(200)
    expect(body.outcome).toBe('created')
    expect(body.contact).toMatchObject({
      id: 1,
      name: 'Émile Durand',
      emails: ['emile@contoso.com', 'emile.durand@fabrikam.com'],
      phone: null,
      notes: null,
      status: 'new',
      owner_person_id: null,
      follow_up_on: null,
    })
  })

  it('answers the contact that already has one of the addresses, unchanged', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile Durand', emails: ['emile@contoso.com'] })
    const { body } = await callAction(database, ana, 'contact.create', {
      name: 'Someone else',
      emails: ['new@contoso.com', 'EMILE@contoso.com'],
    })
    expect(body).toEqual({ contact: emile, outcome: 'found' })
    const { body: list } = await callAction(database, ana, 'contact.list', {})
    expect(list.total).toBe(1)
  })

  it('restores the deleted contact whose address is created again', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile Durand', emails: ['emile@contoso.com'] })
    await callAction(database, ana, 'contact.delete', { ids: [emile.id] })
    const { body } = await callAction(database, ana, 'contact.create', { name: 'Emile', emails: ['emile@contoso.com'] })
    expect(body).toEqual({ contact: emile, outcome: 'restored' })
  })

  it('creates two contacts that share no address, and two contacts without any', async () => {
    const database = createTestDatabase()
    await createContact(database, { name: 'Émile Durand' })
    await createContact(database, { name: 'Émile Durand' })
    await createContact(database, { name: 'Zoé Martin', emails: ['zoe@contoso.com'] })
    const { body } = await callAction(database, ana, 'contact.list', {})
    expect(body.total).toBe(3)
  })

  it('refuses an owner who is not on the team and an invalid input', async () => {
    const database = createTestDatabase()
    const unknownOwner = await callAction(database, ana, 'contact.create', { name: 'Émile', owner_person_id: 99 })
    expect(unknownOwner.status).toBe(404)
    const invalid = await callAction(database, ana, 'contact.create', { name: '', emails: ['not an address'] })
    expect(invalid.status).toBe(400)
    const { body } = await callAction(database, ana, 'contact.list', {})
    expect(body.total).toBe(0)
  })
})

describe('contact.get', () => {
  it('answers a contact and refuses an unknown or deleted one', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile Durand', emails: ['emile@contoso.com'] })
    expect((await callAction(database, ana, 'contact.get', { id: emile.id })).body).toEqual({ contact: emile })
    expect((await callAction(database, ana, 'contact.get', { id: 99 })).status).toBe(404)
    await callAction(database, ana, 'contact.delete', { ids: [emile.id] })
    expect((await callAction(database, ana, 'contact.get', { id: emile.id })).status).toBe(404)
  })
})

describe('contact.update', () => {
  it('changes the fields sent and no other', async () => {
    const database = createTestDatabase()
    const { body: created } = await callAction(database, ana, 'contact.create', {
      name: 'Émile Durand',
      emails: ['emile@contoso.com'],
      phone: '+33 1 23 45 67 89',
      notes: 'Met in Besançon.',
      status: 'in_discussion',
      owner_person_id: 1,
      follow_up_on: '2027-01-15',
    })
    expect(created.contact.owner_name).toBe('Ana López')
    const { status, body } = await callAction(database, ana, 'contact.update', { id: created.contact.id, status: 'customer' })
    expect(status).toBe(200)
    expect(body.contact).toEqual({ ...created.contact, status: 'customer', updated_at: body.contact.updated_at })
  })

  it('empties a field sent as null or as an empty text', async () => {
    const database = createTestDatabase()
    const { body: created } = await callAction(database, ana, 'contact.create', {
      name: 'Émile Durand', phone: '+33 1 23 45 67 89', notes: 'Met in Besançon.', owner_person_id: 1, follow_up_on: '2027-01-15',
    })
    const { body } = await callAction(database, ana, 'contact.update', {
      id: created.contact.id, phone: '', notes: null, owner_person_id: null, follow_up_on: null,
    })
    expect(body.contact).toMatchObject({ name: 'Émile Durand', phone: null, notes: null, owner_person_id: null, follow_up_on: null })
  })

  it('replaces the whole list of addresses, in the order sent', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile', emails: ['a@contoso.com', 'b@contoso.com'] })
    const { body } = await callAction(database, ana, 'contact.update', { id: emile.id, emails: ['C@contoso.com', 'a@contoso.com'] })
    expect(body.contact.emails).toEqual(['c@contoso.com', 'a@contoso.com'])
    // The address taken off is free again.
    const { body: other } = await callAction(database, ana, 'contact.create', { name: 'Zoé', emails: ['b@contoso.com'] })
    expect(other.outcome).toBe('created')
  })

  it('refuses an address that belongs to another contact, deleted or not, and changes nothing', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile', emails: ['emile@contoso.com'] })
    const zoe = await createContact(database, { name: 'Zoé', emails: ['zoe@contoso.com'] })
    const taken = await callAction(database, ana, 'contact.update', { id: zoe.id, name: 'Zoé Martin', emails: ['emile@contoso.com'] })
    expect(taken.status).toBe(409)
    expect(taken.body).toEqual({ error: 'conflict', message: 'emile@contoso.com already belongs to the contact Émile.' })

    await callAction(database, ana, 'contact.delete', { ids: [emile.id] })
    const takenByDeleted = await callAction(database, ana, 'contact.update', { id: zoe.id, emails: ['emile@contoso.com'] })
    expect(takenByDeleted.body).toEqual({ error: 'conflict', message: 'emile@contoso.com already belongs to the deleted contact Émile.' })
    expect((await callAction(database, ana, 'contact.get', { id: zoe.id })).body).toEqual({ contact: zoe })
  })

  it('refuses an unknown contact, a deleted one and an owner who is not on the team', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile' })
    expect((await callAction(database, ana, 'contact.update', { id: 99, name: 'Nobody' })).status).toBe(404)
    expect((await callAction(database, ana, 'contact.update', { id: emile.id, owner_person_id: 99 })).status).toBe(404)
    await callAction(database, ana, 'contact.delete', { ids: [emile.id] })
    expect((await callAction(database, ana, 'contact.update', { id: emile.id, name: 'Emile' })).status).toBe(404)
  })
})

describe('contact.list', () => {
  it('pages through every contact once, whatever is created or deleted between two pages', async () => {
    const database = createTestDatabase()
    // Five contacts share one instant on purpose: only the id then orders them.
    for (const name of ['A', 'B', 'C', 'D', 'E']) await createContact(database, { name })
    await database.prepare('update contacts set created_at = ?1').bind('2026-01-01T00:00:00.000Z').run()

    const firstPage = await callAction(database, ana, 'contact.list', { limit: 2 })
    expect(namesOf(firstPage.body)).toEqual(['E', 'D'])
    expect(firstPage.body.total).toBe(5)

    await createContact(database, { name: 'F' })
    await callAction(database, ana, 'contact.delete', { ids: [firstPage.body.contacts[1].id] })

    const secondPage = await callAction(database, ana, 'contact.list', { limit: 2, cursor: firstPage.body.next_cursor })
    expect(namesOf(secondPage.body)).toEqual(['C', 'B'])
    const lastPage = await callAction(database, ana, 'contact.list', { limit: 2, cursor: secondPage.body.next_cursor })
    expect(namesOf(lastPage.body)).toEqual(['A'])
    expect(lastPage.body.next_cursor).toBeNull()
  })

  it('answers a page without the notes, under the 64 KiB of a tool however long they are, and contact.get with them', async () => {
    const database = createTestDatabase()
    const longNotes = 'n'.repeat(20_000)
    for (let index = 0; index < CONTACT_LIST_PAGE_SIZE; index += 1) {
      await createContact(database, { name: `Contact ${index}`, emails: [`contact${index}@fabrikam.com`], notes: longNotes })
    }
    const { body } = await callAction(database, ana, 'contact.list', {})
    expect(body.contacts).toHaveLength(CONTACT_LIST_PAGE_SIZE)
    expect(body.contacts[0]).not.toHaveProperty('notes')
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(64 * 1024)
    expect((await callAction(database, ana, 'contact.get', { id: 1 })).body.contact.notes).toBe(longNotes)
  })

  it('answers no cursor when the last page is full', async () => {
    const database = createTestDatabase()
    for (const name of ['A', 'B']) await createContact(database, { name })
    const { body } = await callAction(database, ana, 'contact.list', { limit: 2 })
    expect(body.next_cursor).toBeNull()
  })

  it('sorts by name without regard to accents and case, in both directions and across pages', async () => {
    const database = createTestDatabase()
    for (const name of ['Zoé', 'émile', 'Eric', 'Élodie', 'adam']) await createContact(database, { name })
    const ascending = await callAction(database, ana, 'contact.list', { sort_by: 'name', sort_direction: 'asc', limit: 3 })
    expect(namesOf(ascending.body)).toEqual(['adam', 'Élodie', 'émile'])
    const nextPage = await callAction(database, ana, 'contact.list', {
      sort_by: 'name', sort_direction: 'asc', limit: 3, cursor: ascending.body.next_cursor,
    })
    expect(namesOf(nextPage.body)).toEqual(['Eric', 'Zoé'])
    const descending = await callAction(database, ana, 'contact.list', { sort_by: 'name', sort_direction: 'desc' })
    expect(namesOf(descending.body)).toEqual(['Zoé', 'Eric', 'émile', 'Élodie', 'adam'])
  })

  it('sorts by follow-up date, the contacts without one before every date, across pages', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'contact.create', { name: 'Later', follow_up_on: '2027-03-01' })
    await callAction(database, ana, 'contact.create', { name: 'No date' })
    await callAction(database, ana, 'contact.create', { name: 'Sooner', follow_up_on: '2027-01-15' })
    await callAction(database, ana, 'contact.create', { name: 'No date either' })
    const firstPage = await callAction(database, ana, 'contact.list', { sort_by: 'follow_up_on', sort_direction: 'asc', limit: 3 })
    expect(namesOf(firstPage.body)).toEqual(['No date', 'No date either', 'Sooner'])
    const secondPage = await callAction(database, ana, 'contact.list', {
      sort_by: 'follow_up_on', sort_direction: 'asc', limit: 3, cursor: firstPage.body.next_cursor,
    })
    expect(namesOf(secondPage.body)).toEqual(['Later'])
  })

  it('filters by status, owner and words, and counts and lists the ids of what the same filters match', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'contact.create', { name: 'Émile Durand', status: 'customer', owner_person_id: 1 })
    await callAction(database, ana, 'contact.create', { name: 'Zoé Martin', status: 'customer', notes: 'Knows Émile.' })
    await callAction(database, ana, 'contact.create', { name: 'Hélène Lefèvre', owner_person_id: 1 })
    const deleted = await createContact(database, { name: 'Emile Deleted' })
    await callAction(database, ana, 'contact.delete', { ids: [deleted.id] })

    const customers = await callAction(database, ana, 'contact.list', { status: 'customer', limit: 1 })
    expect(customers.body.total).toBe(2)
    expect(customers.body.contacts).toHaveLength(1)
    expect((await callAction(database, ana, 'contact.list_ids', { status: 'customer' })).body).toEqual({ ids: [1, 2] })

    expect((await callAction(database, ana, 'contact.list_ids', { owner_person_id: 1 })).body).toEqual({ ids: [1, 3] })
    expect((await callAction(database, ana, 'contact.list_ids', { query: 'emile' })).body).toEqual({ ids: [1, 2] })
    expect((await callAction(database, ana, 'contact.list_ids', { query: 'emi', status: 'customer', owner_person_id: 1 })).body)
      .toEqual({ ids: [1] })
    expect((await callAction(database, ana, 'contact.list_ids', { query: '   ' })).body).toEqual({ ids: [1, 2, 3] })
    expect((await callAction(database, ana, 'contact.list_ids', {})).body).toEqual({ ids: [1, 2, 3] })
  })

  it('refuses a cursor it did not answer', async () => {
    const { status } = await callAction(createTestDatabase(), ana, 'contact.list', { cursor: 'page 2' })
    expect(status).toBe(400)
  })

  it('refuses a cursor replayed under another sort or other filters, instead of an empty page read as the end', async () => {
    const database = createTestDatabase()
    for (const name of ['A', 'B', 'C']) await createContact(database, { name })
    const firstPage = await callAction(database, ana, 'contact.list', { sort_by: 'name', sort_direction: 'asc', limit: 2 })
    for (const otherListing of [{ sort_by: 'name', sort_direction: 'desc' }, { sort_by: 'name', sort_direction: 'asc', query: 'b' }] as const) {
      const { status, body } = await callAction(database, ana, 'contact.list', {
        ...otherListing, limit: 2, cursor: firstPage.body.next_cursor!,
      })
      expect(status).toBe(400)
      expect(body).toMatchObject({ error: 'invalid_request', message: expect.stringContaining('without cursor') })
    }
  })

  it('names each wrong field before its message, a schema\'s own message included', async () => {
    const database = createTestDatabase()
    const tooMany = (await callAction(database, ana, 'contact.list', { limit: 101 })).body
    expect(tooMany).toMatchObject({ error: 'invalid_request', message: expect.stringMatching(/^limit: .*100/) })
    expect((await callAction(database, ana, 'contact.create', { emails: ['nope'] } as never)).body.message)
      .toMatch(/^name: .* emails\[0\]: /)
    expect((await callAction(database, ana, 'contact.create', { name: '' })).body.message).toBe('name: Enter a name.')
  })
})

describe('contact.delete and contact.restore', () => {
  it('answer the ids they changed, and no other', async () => {
    const database = createTestDatabase()
    for (const name of ['A', 'B', 'C']) await createContact(database, { name })
    expect((await callAction(database, ana, 'contact.delete', { ids: [1, 2, 99] })).body).toEqual({ deleted_ids: [1, 2] })
    expect((await callAction(database, ana, 'contact.delete', { ids: [2, 3] })).body).toEqual({ deleted_ids: [3] })
    expect((await callAction(database, ana, 'contact.list', {})).body.total).toBe(0)

    expect((await callAction(database, ana, 'contact.restore', { ids: [1, 3, 99] })).body).toEqual({ restored_ids: [1, 3] })
    expect((await callAction(database, ana, 'contact.restore', { ids: [1] })).body).toEqual({ restored_ids: [] })
    expect((await callAction(database, ana, 'contact.list_ids', {})).body).toEqual({ ids: [1, 3] })
  })

  it('bring a contact back as it was, findable again', async () => {
    const database = createTestDatabase()
    const emile = await createContact(database, { name: 'Émile Durand', emails: ['emile@contoso.com'], notes: 'Met in Besançon.' })
    await callAction(database, ana, 'contact.delete', { ids: [emile.id] })
    expect((await callAction(database, ana, 'search.query', { query: 'besancon' })).body.contacts).toEqual([])
    await callAction(database, ana, 'contact.restore', { ids: [emile.id] })
    expect((await callAction(database, ana, 'contact.get', { id: emile.id })).body).toEqual({ contact: emile })
    expect((await callAction(database, ana, 'search.query', { query: 'besancon' })).body.contacts).toHaveLength(1)
  })
})

describe('internal.purge', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

  it('erases the contacts deleted more than 30 days ago, with their addresses and their search row', async () => {
    const database = createTestDatabase()
    for (const name of ['Kept', 'Deleted yesterday', 'Deleted long ago']) {
      await createContact(database, { name, emails: [`${name.replaceAll(' ', '.')}@contoso.com`] })
    }
    await database.prepare('update contacts set deleted_at = ?1 where id = 2').bind(daysAgo(29)).run()
    await database.prepare('update contacts set deleted_at = ?1 where id = 3').bind(daysAgo(31)).run()

    const { status, body } = await callAction(database, cronCaller, 'internal.purge', {})
    expect(status).toBe(200)
    expect(body).toEqual({ purged_contact_count: 1, purged_message_count: 0 })
    expect((await database.prepare('select id from contacts order by id').all()).results).toEqual([{ id: 1 }, { id: 2 }])
    expect((await database.prepare('select contact_id from contact_emails order by contact_id').all()).results)
      .toEqual([{ contact_id: 1 }, { contact_id: 2 }])
    expect((await database.prepare('select rowid from contacts_search order by rowid').all()).results)
      .toEqual([{ rowid: 1 }, { rowid: 2 }])

    // The purged address is free: creating it again makes a new contact.
    const { body: created } = await callAction(database, ana, 'contact.create', { name: 'New', emails: ['deleted.long.ago@contoso.com'] })
    expect(created.outcome).toBe('created')
  })

  it('is refused to a person', async () => {
    const { status } = await callAction(createTestDatabase(), ana, 'internal.purge', {})
    expect(status).toBe(403)
  })
})
