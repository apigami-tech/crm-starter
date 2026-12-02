import { describe, expect, it } from 'vitest'
import { MAIL_APP_ID } from './mail-app'
import { callAction, createFakeOutside, createTestDatabase, eventCaller } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }

const connection = {
  id: 'con_ana',
  status: 'active',
  account: { id: 'Ana@Contoso.com', name: null },
  updated_at: '2026-11-01T10:00:00.000Z',
  extensions: { nylas: { grant_id: 'grant_ana' } },
}

const connectionEventOf = (type: string, data: unknown, fields: Record<string, unknown> = {}) => ({
  id: 'evt_1', type, created_at: '2026-11-20T10:00:00.000Z', app_id: MAIL_APP_ID, user_ref: 'usr_ana', install_ref: null, data, ...fields,
})

const seeded = async () => {
  const database = createTestDatabase()
  const outside = createFakeOutside()
  outside.connectionsByUserRef.usr_ana = [connection]
  const listMailboxes = async () => (await callAction(database, ana, 'mailbox.list', {}, outside.fetch)).body.mailboxes
  const receive = async (event: ReturnType<typeof connectionEventOf>) => (
    (await callAction(database, eventCaller, 'internal.receive_connection_event', event, outside.fetch)).body.outcome
  )
  return { database, outside, listMailboxes, receive }
}

describe('mailbox.list', () => {
  it('copies the mailboxes the caller attached in Mails et agenda, their address in its canonical form', async () => {
    const { listMailboxes } = await seeded()
    expect(await listMailboxes()).toEqual([{ connection_id: 'con_ana', email: 'ana@contoso.com', status: 'active' }])
    expect(await listMailboxes()).toHaveLength(1)
  })

  it('answers no mailbox to a member who has not accepted Mails et agenda', async () => {
    const { database } = await seeded()
    const refuse = () => Response.json({ error: 'subapp_not_accepted' }, { status: 403 })
    expect((await callAction(database, ana, 'mailbox.list', {}, refuse)).body).toEqual({ mailboxes: [] })
  })
})

describe('a connection event', () => {
  it('stores the newest state of a mailbox, and ignores an older one', async () => {
    const { listMailboxes, receive } = await seeded()
    await listMailboxes()
    expect(await receive(connectionEventOf('connection.deleted', { ...connection, status: 'revoked', updated_at: '2026-11-02T10:00:00.000Z' }))).toBe('saved')
    expect(await receive(connectionEventOf('connection.updated', connection))).toBe('ignored')
    expect((await listMailboxes())[0].status).toBe('revoked')
  })

  it('has the history read again for a mailbox that becomes active again', async () => {
    const { database, listMailboxes, receive } = await seeded()
    await listMailboxes()
    await database.prepare("update member_mailboxes set history_queued_at = '2026-11-01T10:05:00.000Z'").run()
    const historyQueuedAt = async () => (await database.prepare('select history_queued_at from member_mailboxes').first<{ history_queued_at: string | null }>())!.history_queued_at

    await receive(connectionEventOf('connection.updated', { ...connection, status: 'reconnect_required', updated_at: '2026-11-02T10:00:00.000Z' }))
    expect(await historyQueuedAt()).not.toBeNull()
    await receive(connectionEventOf('connection.updated', { ...connection, updated_at: '2026-11-03T10:00:00.000Z' }))
    expect(await historyQueuedAt()).toBeNull()
  })

  it('answers "ignored" for another application, another shape, and a person who never opened the CRM', async () => {
    const { database, receive } = await seeded()
    expect(await receive(connectionEventOf('connection.created', connection))).toBe('ignored')
    await callAction(database, ana, 'me.get', {})
    expect(await receive(connectionEventOf('connection.created', connection, { app_id: 'another-connector' }))).toBe('ignored')
    expect(await receive(connectionEventOf('connection.created', { id: 'con_phone', status: 'active', number: '+33123456789' }))).toBe('ignored')
    expect(await receive(connectionEventOf('connection.created', null))).toBe('ignored')
    expect(await receive(connectionEventOf('connection.created', connection))).toBe('saved')
  })

  it('is refused from a page', async () => {
    const { database } = await seeded()
    expect((await callAction(database, ana, 'internal.receive_connection_event', connectionEventOf('connection.created', connection))).status).toBe(403)
  })
})
