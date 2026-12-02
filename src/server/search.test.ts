import { describe, expect, it } from 'vitest'
import { SNIPPET_MATCH_END, SNIPPET_MATCH_START } from '@/shared/search'
import { matchExpressionOf } from './search'
import { callAction, createFakeOutside, createTestDatabase, cronCaller, runWaitingTasks } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }

const seededDatabase = async () => {
  const database = createTestDatabase()
  await callAction(database, ana, 'contact.create', {
    name: 'Hélène Lefèvre',
    emails: ['helene.lefevre@contoso.com'],
    phone: '+33 1 23 45 67 89',
    notes: 'Met at the trade fair in Besançon. Wants a quote before March.',
  })
  await callAction(database, ana, 'contact.create', { name: 'Jean-Pierre O\'Neil', notes: 'Introduced by Hélène.' })
  return database
}

const namesFoundBy = async (query: string) => {
  const { status, body } = await callAction(await seededDatabase(), ana, 'search.query', { query })
  expect(status).toBe(200)
  return body.contacts.map((contact: { name: string }) => contact.name)
}

describe('matchExpressionOf', () => {
  it('quotes and stars every word, so that nothing typed is read as FTS5 syntax', () => {
    expect(matchExpressionOf('jean pi')).toBe('"jean"* "pi"*')
    expect(matchExpressionOf('say "hi" AND -x')).toBe('"say"* """hi"""* "AND"* "-x"*')
  })

  it('reads a control character as a space, and answers null when no word is left', () => {
    expect(matchExpressionOf('jean\u0000pi')).toBe('"jean"* "pi"*')
    expect(matchExpressionOf(' \u0000\t ')).toBeNull()
  })
})

describe('search.query', () => {
  it('ignores accents and case, in the text typed and in the text stored', async () => {
    expect(await namesFoundBy('helene')).toEqual(['Hélène Lefèvre', 'Jean-Pierre O\'Neil'])
    expect(await namesFoundBy('BESANCON')).toEqual(['Hélène Lefèvre'])
    expect(await namesFoundBy('Lefèvre')).toEqual(['Hélène Lefèvre'])
  })

  it('ranks a match in the name before a match in the notes', async () => {
    expect((await namesFoundBy('hélène'))[0]).toBe('Hélène Lefèvre')
  })

  it('finds an unfinished word, an address, a part of a phone number and every word typed', async () => {
    expect(await namesFoundBy('lef')).toEqual(['Hélène Lefèvre'])
    expect(await namesFoundBy('helene.lefevre@contoso.com')).toEqual(['Hélène Lefèvre'])
    expect(await namesFoundBy('67 89')).toEqual(['Hélène Lefèvre'])
    expect(await namesFoundBy('jean-pi')).toEqual(['Jean-Pierre O\'Neil'])
    expect(await namesFoundBy('o\'ne')).toEqual(['Jean-Pierre O\'Neil'])
    expect(await namesFoundBy('helene quote')).toEqual(['Hélène Lefèvre'])
    expect(await namesFoundBy('helene nothing')).toEqual([])
  })

  it('answers the addresses and a plain-text snippet with the match between the two marks', async () => {
    const { body } = await callAction(await seededDatabase(), ana, 'search.query', { query: 'besancon' })
    expect(body.contacts).toHaveLength(1)
    expect(body.contacts[0]).toMatchObject({ contact_id: 1, emails: ['helene.lefevre@contoso.com'] })
    expect(body.contacts[0].snippet).toContain(`${SNIPPET_MATCH_START}Besançon${SNIPPET_MATCH_END}`)
  })

  it('takes whatever is typed without an error', async () => {
    for (const query of ['--', '""', '**', '()', 'AND', 'NEAR(a b)', 'title:x', '^x', 'a\u0000b', '🙂🙂']) {
      const { status } = await callAction(await seededDatabase(), ana, 'search.query', { query })
      expect(status, query).toBe(200)
    }
  })

  it('follows what an update writes, and answers no more than the limit', async () => {
    const database = await seededDatabase()
    await callAction(database, ana, 'contact.update', { id: 2, name: 'Jean-Pierre Hélène', notes: 'Prefers the phone.', emails: ['jp@fabrikam.com'] })
    const found = async (query: string) => (await callAction(database, ana, 'search.query', { query })).body.contacts.length
    expect(await found('introduced')).toBe(0)
    expect(await found('prefers')).toBe(1)
    expect(await found('jp@fabrikam.com')).toBe(1)
    expect(await found('helene')).toBe(2)
    expect((await callAction(database, ana, 'search.query', { query: 'helene', limit: 1 })).body.contacts).toHaveLength(1)
  })

  it('finds the mails too, by subject or text whatever the accents, each with a contact that is not deleted', async () => {
    const database = await seededDatabase()
    const outside = createFakeOutside()
    outside.connectionsByUserRef.usr_ana = [{
      id: 'con_ana', status: 'active', account: { id: 'ana@contoso.com' }, updated_at: '2026-11-01T10:00:00.000Z',
      extensions: { nylas: { grant_id: 'grant_ana' } },
    }]
    outside.grantIdsByUserRef.usr_ana = ['grant_ana']
    outside.mailsByGrantId.grant_ana = [{
      id: 'mail_1', subject: 'Réunion à Orléans', from: [{ email: 'helene.lefevre@contoso.com', name: 'Hélène Lefèvre' }],
      to: [{ email: 'ana@contoso.com', name: 'Ana López' }], date: 1_795_174_027, body: '<p>Le contrat est <b>signé</b>, à bientôt.</p>',
      headers: [{ name: 'Message-ID', value: '<meeting@contoso.com>' }],
    }]
    await callAction(database, ana, 'mailbox.list', {}, outside.fetch)
    await callAction(database, cronCaller, 'internal.queue_history', {}, outside.fetch)
    await runWaitingTasks(database, outside)
    const messagesFoundBy = async (query: string) => (await callAction(database, ana, 'search.query', { query })).body.messages

    expect(await messagesFoundBy('reunion orleans')).toEqual([{
      message_id: 1, contact_id: 1, contact_name: 'Hélène Lefèvre', subject: 'Réunion à Orléans', sent_at: '2026-11-20T11:27:07.000Z',
      snippet: 'Le contrat est signé, à bientôt.',
    }])
    expect((await messagesFoundBy('SIGNE'))[0].snippet).toBe(`Le contrat est ${SNIPPET_MATCH_START}signé${SNIPPET_MATCH_END}, à bientôt.`)
    expect(await messagesFoundBy('helene')).toEqual([])

    await callAction(database, ana, 'contact.delete', { ids: [1] })
    expect(await messagesFoundBy('signe')).toEqual([])
  })

  it('answers snippets, so that 20 contacts and 20 mails of the longest texts stay under the 64 KiB of a tool', async () => {
    const database = createTestDatabase()
    const outside = createFakeOutside()
    outside.connectionsByUserRef.usr_ana = [{
      id: 'con_ana', status: 'active', account: { id: 'ana@contoso.com' }, updated_at: '2026-11-01T10:00:00.000Z',
      extensions: { nylas: { grant_id: 'grant_ana' } },
    }]
    outside.grantIdsByUserRef.usr_ana = ['grant_ana']
    outside.mailsByGrantId.grant_ana = []
    for (let index = 0; index < 20; index += 1) {
      await callAction(database, ana, 'contact.create', { name: `Contact ${index}`, emails: [`contact${index}@fabrikam.com`], notes: `lunch ${'word '.repeat(3_998)}` })
      outside.mailsByGrantId.grant_ana.push({
        id: `mail_${index}`, subject: 'Lunch', from: [{ email: `contact${index}@fabrikam.com`, name: null }],
        to: [{ email: 'ana@contoso.com', name: 'Ana López' }], date: 1_795_174_027, body: `lunch ${'word '.repeat(9_998)}`,
        headers: [{ name: 'Message-ID', value: `<lunch-${index}@fabrikam.com>` }],
      })
    }
    await callAction(database, ana, 'mailbox.list', {}, outside.fetch)
    await callAction(database, cronCaller, 'internal.queue_history', {}, outside.fetch)
    await runWaitingTasks(database, outside)

    const { body } = await callAction(database, ana, 'search.query', { query: 'lunch', limit: 20 })
    expect([body.contacts.length, body.messages.length]).toEqual([20, 20])
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(64 * 1024)
  })

  it('refuses a query of fewer than two characters', async () => {
    const { status } = await callAction(await seededDatabase(), ana, 'search.query', { query: ' h ' })
    expect(status).toBe(400)
  })
})
