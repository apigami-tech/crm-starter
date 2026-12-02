import { describe, expect, it } from 'vitest'
import type { Database } from './database'
import { callAction, createTestDatabase } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }
const ben = { user_ref: 'usr_ben', identity: { name: 'Ben Okafor', email: 'Ben@Contoso.com' } }

describe('person.invite', () => {
  it('lets the invited person in, whoever on the team invited them', async () => {
    const database = createTestDatabase()
    expect((await callAction(database, ben, 'person.list', {})).status).toBe(200)
    expect((await callAction(database, ana, 'person.list', {})).status).toBe(403)

    const { status, body } = await callAction(database, ben, 'person.invite', { email: ' Ana@Contoso.com ' })
    expect(status).toBe(200)
    expect(body).toEqual({ person: { id: 2, email: 'ana@contoso.com', name: null, has_joined: false } })

    expect((await callAction(database, ana, 'person.list', {})).body).toEqual({
      people: [
        { id: 1, email: 'ben@contoso.com', name: 'Ben Okafor', has_joined: true },
        { id: 2, email: 'ana@contoso.com', name: 'Ana López', has_joined: true },
      ],
    })
  })

  it('answers the person already on the team instead of inviting them twice', async () => {
    const database = createTestDatabase()
    const { body } = await callAction(database, ana, 'person.invite', { email: 'ANA@contoso.com' })
    expect(body).toEqual({ person: { id: 1, email: 'ana@contoso.com', name: 'Ana López', has_joined: true } })
    expect((await callAction(database, ana, 'person.list', {})).body.people).toHaveLength(1)
  })

  it('refuses what is not an email address', async () => {
    const { status } = await callAction(createTestDatabase(), ana, 'person.invite', { email: 'ben' })
    expect(status).toBe(400)
  })
})

describe('person.remove', () => {
  it('shuts the person out and leaves the contacts they owned without an owner', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'person.invite', { email: 'ben@contoso.com' })
    const { body: created } = await callAction(database, ben, 'contact.create', { name: 'Émile Durand', owner_person_id: 2 })
    expect(created.contact.owner_person_id).toBe(2)

    expect((await callAction(database, ana, 'person.remove', { id: 2 })).body).toEqual({ removed_id: 2 })
    expect((await callAction(database, ben, 'contact.list', {})).status).toBe(403)
    const { body } = await callAction(database, ana, 'contact.get', { id: created.contact.id })
    expect(body.contact.owner_person_id).toBeNull()
  })

  it('refuses a person to remove themself, and an unknown person', async () => {
    const database = createTestDatabase()
    const self = await callAction(database, ana, 'person.remove', { id: 1 })
    expect(self.status).toBe(409)
    expect((await callAction(database, ana, 'person.remove', { id: 99 })).status).toBe(404)
    expect((await callAction(database, ana, 'person.list', {})).body.people).toHaveLength(1)
  })

  it('refuses a removal asked by a person who was removed meanwhile, so that two people never empty the team', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'person.invite', { email: 'ben@contoso.com' })
    // Ben removes Ana after her own request was let in by the team gate, and before it deletes him.
    const databaseWhereAnaIsRemovedMeanwhile: Database = {
      ...database,
      prepare: (sql) => {
        if (sql.startsWith('delete from people')) void database.prepare('delete from people where id = 1').run()
        return database.prepare(sql)
      },
    }

    expect((await callAction(databaseWhereAnaIsRemovedMeanwhile, ana, 'person.remove', { id: 2 })).status).toBe(404)
    expect((await callAction(database, ben, 'person.list', {})).body.people).toHaveLength(1)
  })
})
