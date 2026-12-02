import { describe, expect, it } from 'vitest'
import { callAction, createTestDatabase } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'Ana@Contoso.com' } }
const ben = { user_ref: 'usr_ben', identity: { name: 'Ben Okafor', email: 'ben@contoso.com' } }

describe('me.get', () => {
  it('lets the first person who opens the CRM into an empty team', async () => {
    const database = createTestDatabase()
    const { status, body } = await callAction(database, ana, 'me.get', {})
    expect(status).toBe(200)
    expect(body).toEqual({ person: { id: 1, email: 'ana@contoso.com', name: 'Ana López', has_joined: true } })
  })

  it('refuses a person nobody invited', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'me.get', {})
    const { status, body } = await callAction(database, ben, 'me.get', {})
    expect(status).toBe(403)
    expect(body).toEqual({ error: 'forbidden', message: 'ben@contoso.com has not been invited to this CRM.' })
  })

  it('records the name and user_ref of an invited person at their first call', async () => {
    const database = createTestDatabase()
    await callAction(database, ana, 'me.get', {})
    await database.prepare('insert into people (email, created_at) values (?1, ?2)').bind('ben@contoso.com', '2026-01-01T00:00:00.000Z').run()
    const { body } = await callAction(database, ben, 'me.get', {})
    expect(body).toEqual({ person: { id: 2, email: 'ben@contoso.com', name: 'Ben Okafor', has_joined: true } })
  })

  it('refuses a person who has not granted their identity', async () => {
    const { status } = await callAction(createTestDatabase(), { user_ref: 'usr_ana', identity: null }, 'me.get', {})
    expect(status).toBe(403)
  })

  it('refuses a request without a valid run token', async () => {
    const { status } = await callAction(createTestDatabase(), null, 'me.get', {})
    expect(status).toBe(401)
  })
})
