import { describe, expect, it } from 'vitest'
import { correspondentsOf } from './gmail'
import { callAction, createFakeOutside, createTestDatabase } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }

// What tabs.read answers for an open conversation: one span per participant and per mail, the end cut.
const CONVERSATION_HTML = `
  <span class="gD" email="Helene.Lefevre@fabrikam.com" name="Hélène Lefèvre"><span>Hélène Lefèvre</span></span>
  <span class="g2" email="ana.lopez@contoso.com" name="me">me</span>
  <span class="g2" email="jp@fabrikam.com" name="Jean-Pierre O&#39;Neil">Jean-Pierre</span>
  <span class="gD" email="helene.lefevre@fabrikam.com" name="Hélène Lefèvre">Hélène Lefèvre</span>
  <span class="g2" email="unnamed@fabrikam.com" name="unnamed@fabrikam.com">unnamed</span>
  <span class="g2" email="cut@fabrikam`

const CONVERSATION_URL = 'https://mail.google.com/mail/u/0/#inbox/FMfcgzQbfLkW'

describe('correspondentsOf', () => {
  it('reads each address once with its name, and drops a tag the cut left unfinished', () => {
    expect(correspondentsOf(CONVERSATION_HTML)).toEqual([
      { email: 'helene.lefevre@fabrikam.com', name: 'Hélène Lefèvre' },
      { email: 'ana.lopez@contoso.com', name: 'me' },
      { email: 'jp@fabrikam.com', name: 'Jean-Pierre O\'Neil' },
      { email: 'unnamed@fabrikam.com', name: null },
    ])
  })
})

describe('gmail.list_correspondents', () => {
  const seeded = async () => {
    const database = createTestDatabase()
    const outside = createFakeOutside()
    outside.connectionsByUserRef.usr_ana = [{
      id: 'con_ana', status: 'active', account: { id: 'ana.lopez@contoso.com' }, updated_at: '2026-11-01T10:00:00.000Z',
      extensions: { nylas: { grant_id: 'grant_ana' } },
    }]
    await callAction(database, ana, 'mailbox.list', {}, outside.fetch)
    await callAction(database, ana, 'contact.create', { name: 'Hélène Lefèvre', emails: ['helene.lefevre@fabrikam.com'] })
    const listCorrespondents = (tabId: number | null = 1042) => (
      callAction(database, ana, 'gmail.list_correspondents', { tab_id: tabId, url: CONVERSATION_URL }, outside.fetch)
    )
    return { database, outside, listCorrespondents }
  }

  it('answers the people of the open conversation without the caller, each with their contact when known', async () => {
    const { outside, listCorrespondents } = await seeded()
    outside.gmailTabHtml = CONVERSATION_HTML
    expect((await listCorrespondents()).body.correspondents).toEqual([
      { email: 'helene.lefevre@fabrikam.com', name: 'Hélène Lefèvre', contact: { id: 1, name: 'Hélène Lefèvre' } },
      { email: 'jp@fabrikam.com', name: 'Jean-Pierre O\'Neil', contact: null },
      { email: 'unnamed@fabrikam.com', name: null, contact: null },
    ])
  })

  it('reads the mails of the open conversation alone, in the panel\'s tab', async () => {
    const { outside, listCorrespondents } = await seeded()
    await listCorrespondents()
    // The list of mails has a span[email] per row too: outside a list item, it is not a correspondent.
    expect(outside.tabReads[0].selector).toBe('title, div[role="main"] [role="listitem"] span[email]')
    expect(outside.tabReads[0].tabId).toBe(1042)
  })

  it('finds the tab by its address when Apigami names none, the one in front first', async () => {
    const { outside, listCorrespondents } = await seeded()
    outside.gmailTabs = [
      { id: 7, url: 'https://mail.google.com/mail/u/1/#inbox', active: true },
      { id: 8, url: CONVERSATION_URL, active: false },
      { id: 9, url: CONVERSATION_URL, active: true },
    ]
    await listCorrespondents(null)
    expect(outside.tabReads[0].tabId).toBe(9)
  })

  it('offers to create a deleted contact again, and answers nobody on the list of mails', async () => {
    const { database, outside, listCorrespondents } = await seeded()
    outside.gmailTabHtml = CONVERSATION_HTML
    await callAction(database, ana, 'contact.delete', { ids: [1] })
    expect((await listCorrespondents()).body.correspondents[0].contact).toBeNull()
    outside.gmailTabHtml = null
    expect((await listCorrespondents()).body).toEqual({ correspondents: [] })
  })

  it('says the tab could not be read when Apigami refuses the operation', async () => {
    const { database } = await seeded()
    // What a failed operation answers to an app's code: no JSON.
    const refuse = () => new Response('error code: 502\n', { status: 502 })
    expect((await callAction(database, ana, 'gmail.list_correspondents', { tab_id: 1042, url: CONVERSATION_URL }, refuse)).status).toBe(502)
  })
})
