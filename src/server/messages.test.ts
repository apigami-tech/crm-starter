import { beforeEach, describe, expect, it } from 'vitest'
import { MESSAGE_EXCERPT_MAX_LENGTH, MESSAGE_HTML_MAX_LENGTH, MESSAGE_TEXT_MAX_LENGTH, MESSAGE_THREAD_PAGE_SIZE } from '@/shared/messages'
import type { Database } from './database'
import { MAIL_APP_ID } from './mail-app'
import { callAction, createFakeOutside, createTestDatabase, cronCaller, eventCaller, runWaitingTasks, taskCallerFor } from './testing'

const ana = { user_ref: 'usr_ana', identity: { name: 'Ana López', email: 'ana@contoso.com' } }
const ben = { user_ref: 'usr_ben', identity: { name: 'Ben Okafor', email: 'ben@contoso.com' } }
const HELENE = 'helene.lefevre@fabrikam.com'

const connectionOf = (name: 'ana' | 'ben') => ({
  id: `con_${name}`,
  status: 'active',
  account: { id: `${name}@contoso.com`, name: null },
  updated_at: '2026-11-01T10:00:00.000Z',
  extensions: { nylas: { grant_id: `grant_${name}` } },
})

/** A mail as a mailbox holds it. `key` makes its Message-ID: two mailboxes hold the same mail under two ids. */
const mailOf = (id: string, key: string, fields: Record<string, unknown> = {}) => ({
  id,
  subject: 'Quote for March',
  from: [{ email: HELENE, name: 'Hélène Lefèvre' }],
  to: [{ email: 'ana@contoso.com', name: 'Ana López' }],
  cc: [],
  bcc: [],
  date: 1_795_174_027,
  snippet: 'Bonjour',
  body: '<html><head><style>p { color: red }</style></head><body><p>Bonjour Ana,</p><p>Le devis est envoy&#233; &amp; sign&#233;.</p></body></html>',
  folders: ['INBOX'],
  headers: [{ name: 'Message-ID', value: `<${key}@fabrikam.com>` }],
  ...fields,
})

const messageEventOf = (userRef: string, grantId: string, mailId: string) => ({
  id: 'evt_1', type: 'message.created', created_at: '2026-11-20T10:00:00.000Z', app_id: MAIL_APP_ID,
  user_ref: userRef, install_ref: null, data: { id: mailId, grant_id: grantId, subject: 'never read from the event' },
})

let database: Database
let outside: ReturnType<typeof createFakeOutside>

const countOf = async (table: string) => (await database.prepare(`select count(*) as count from ${table}`).first<{ count: number }>())!.count

/** A mail arrives in a mailbox: the event Mails et agenda emits, then the task it queues. */
const receiveMail = async (name: 'ana' | 'ben', mail: ReturnType<typeof mailOf>) => {
  (outside.mailsByGrantId[`grant_${name}`] ??= []).push(mail)
  const received = await callAction(database, eventCaller, 'internal.receive_message_event', messageEventOf(`usr_${name}`, `grant_${name}`, mail.id), outside.fetch)
  return { received, runs: await runWaitingTasks(database, outside) }
}

const runSchedule = async () => {
  const { body } = await callAction(database, cronCaller, 'internal.queue_history', {}, outside.fetch)
  return { queuedTaskCount: body.queued_task_count as number, runs: await runWaitingTasks(database, outside) }
}

// Ana and Ben are on the team, each with an active mailbox, and Hélène is a contact.
beforeEach(async () => {
  database = createTestDatabase()
  outside = createFakeOutside()
  outside.connectionsByUserRef = { usr_ana: [connectionOf('ana')], usr_ben: [connectionOf('ben')] }
  outside.grantIdsByUserRef = { usr_ana: ['grant_ana'], usr_ben: ['grant_ben'] }
  await callAction(database, ana, 'person.invite', { email: 'ben@contoso.com' })
  await callAction(database, ana, 'mailbox.list', {}, outside.fetch)
  await callAction(database, ben, 'mailbox.list', {}, outside.fetch)
  await callAction(database, ana, 'contact.create', { name: 'Hélène Lefèvre', emails: [HELENE] })
  // The history of both mailboxes, empty so far, is queued and read.
  await runSchedule()
})

describe('a mail that arrives', () => {
  it('is read again by a task of the person of the event, and stored with its copy, addresses and search row', async () => {
    const { received, runs } = await receiveMail('ana', mailOf('mail_1', 'quote'))
    expect(received.body).toEqual({ outcome: 'queued' })
    expect(outside.queueSettingsByName.incoming_messages.internal_app_path).toBe('/api/internal/sync_message')
    expect(runs.map((run) => [run.task.id, run.task.user_ref, run.body])).toEqual([['message:grant_ana:mail_1', 'usr_ana', { outcome: 'stored' }]])

    const { body } = await callAction(database, ana, 'contact.list_messages', { contact_id: 1 })
    expect(body.threads).toHaveLength(1)
    expect(body.threads[0].messages[0]).toMatchObject({
      thread_key: '<quote@fabrikam.com>',
      subject: 'Quote for March',
      from: { email: HELENE, name: 'Hélène Lefèvre' },
      to: [{ email: 'ana@contoso.com', name: 'Ana López' }],
      sent_at: '2026-11-20T11:27:07.000Z',
      body_excerpt: 'Bonjour Ana,\nLe devis est envoyé & signé.',
      has_html: true,
    })
  })

  it('is written once for the team when two mailboxes hold it, with one copy each', async () => {
    await receiveMail('ana', mailOf('mail_ana', 'quote'))
    // Ben was in copy: his mailbox knows the same mail under another id and a date one second later.
    await receiveMail('ben', mailOf('mail_ben', 'quote', { date: 1_795_174_028 }))

    expect(await countOf('messages')).toBe(1)
    expect(await countOf('messages_search')).toBe(1)
    const { results } = await database.prepare('select connection_id, mailbox_message_id from message_copies order by connection_id').all()
    expect(results).toEqual([
      { connection_id: 'con_ana', mailbox_message_id: 'mail_ana' },
      { connection_id: 'con_ben', mailbox_message_id: 'mail_ben' },
    ])
    const { body } = await callAction(database, ana, 'message.get', { id: 1 })
    expect(body.message.sent_at).toBe('2026-11-20T11:27:07.000Z')
  })

  it('changes nothing when its event is delivered again', async () => {
    const mail = mailOf('mail_1', 'quote')
    await receiveMail('ana', mail)
    const rowCounts = async () => Promise.all(['messages', 'message_copies', 'message_addresses', 'messages_search'].map(countOf))
    const countsAfterFirstDelivery = await rowCounts()
    outside.mailsByGrantId.grant_ana = []
    const { runs } = await receiveMail('ana', mail)
    expect(runs[0].body).toEqual({ outcome: 'stored' })
    expect(await rowCounts()).toEqual(countsAfterFirstDelivery)
  })

  it('keeps nothing of a mail that touches no address of a contact, nor of a draft', async () => {
    const stranger = await receiveMail('ana', mailOf('mail_1', 'spam', { from: [{ email: 'stranger@northwind.com', name: null }] }))
    const draft = await receiveMail('ana', mailOf('mail_2', 'draft', { folders: ['DRAFTS'] }))
    expect(stranger.runs[0].body).toEqual({ outcome: 'ignored' })
    expect(draft.runs[0].body).toEqual({ outcome: 'ignored' })
    expect(await Promise.all(['messages', 'message_copies', 'message_addresses', 'messages_search'].map(countOf))).toEqual([0, 0, 0, 0])
  })

  it('takes the mailbox own key for a mail without a Message-ID, and the conversation of a reply from References', async () => {
    await receiveMail('ana', mailOf('mail_1', 'unused', { headers: [] }))
    await receiveMail('ana', mailOf('mail_2', 'answer', {
      headers: [
        { name: 'MESSAGE-ID', value: '<answer@fabrikam.com>' },
        { name: 'references', value: '<quote@fabrikam.com> <between@contoso.com>' },
      ],
    }))
    const { results } = await database.prepare('select message_key, thread_key from messages order by id').all()
    expect(results).toEqual([
      { message_key: 'mailbox:grant_ana:mail_1', thread_key: 'mailbox:grant_ana:mail_1' },
      { message_key: '<answer@fabrikam.com>', thread_key: '<quote@fabrikam.com>' },
    ])
  })

  it('answers "ignored", never a refusal, to an event it does not handle', async () => {
    const event = messageEventOf('usr_ana', 'grant_ana', 'mail_1')
    for (const unhandledEvent of [
      { ...event, app_id: 'another-connector' },
      { ...event, data: null },
      { ...event, data: { thread_id: 'no id' } },
      { ...event, user_ref: 'usr_stranger' },
      { ...event, user_ref: null },
    ]) {
      const { status, body } = await callAction(database, eventCaller, 'internal.receive_message_event', unhandledEvent, outside.fetch)
      expect([status, body]).toEqual([200, { outcome: 'ignored' }])
    }
    expect(outside.waitingTasks).toEqual([])
  })

  it('reads a mailbox for its own member only', async () => {
    outside.mailsByGrantId.grant_ana = [mailOf('mail_1', 'quote')]
    const { body } = await callAction(database, taskCallerFor('usr_ben'), 'internal.sync_message', { grant_id: 'grant_ana', message_id: 'mail_1' }, outside.fetch)
    expect(body).toEqual({ outcome: 'ignored' })
    expect(await countOf('messages')).toBe(0)
  })

  it('refuses a page or a tool that calls an internal action', async () => {
    const refusedStatuses = [
      await callAction(database, ana, 'internal.receive_message_event', messageEventOf('usr_ana', 'grant_ana', 'mail_1'), outside.fetch),
      await callAction(database, ana, 'internal.sync_message', { grant_id: 'grant_ana', message_id: 'mail_1' }, outside.fetch),
      await callAction(database, ana, 'internal.sync_history', { grant_id: 'grant_ana', emails: [HELENE] }, outside.fetch),
      await callAction(database, ana, 'internal.queue_history', {}, outside.fetch),
      await callAction(database, ana, 'internal.purge', {}, outside.fetch),
    ].map((answer) => answer.status)
    expect(refusedStatuses).toEqual([403, 403, 403, 403, 403])
  })
})

describe('the history of the exchanges', () => {
  it('is queued once per mailbox and ten addresses, for the member of the mailbox', async () => {
    for (let index = 0; index < 11; index += 1) {
      await callAction(database, ana, 'contact.create', { name: `Contact ${index}`, emails: [`contact-${String(index).padStart(2, '0')}@fabrikam.com`] })
    }
    outside.mailsByGrantId.grant_ben = [mailOf('mail_1', 'old', { from: [{ email: 'contact-10@fabrikam.com', name: null }] })]

    const { runs } = await runSchedule()
    expect(outside.queueSettingsByName.message_history.internal_app_path).toBe('/api/internal/sync_history')
    expect(runs.map((run) => [run.task.id, run.task.user_ref, run.body.stored_count])).toEqual([
      ['history:con_ana:contact-00@fabrikam.com', 'usr_ana', 0],
      ['history:con_ana:contact-10@fabrikam.com', 'usr_ana', 0],
      ['history:con_ben:contact-00@fabrikam.com', 'usr_ben', 0],
      ['history:con_ben:contact-10@fabrikam.com', 'usr_ben', 1],
    ])
    expect((await runSchedule()).queuedTaskCount).toBe(0)
  })

  it('reads every address for a mailbox attached later', async () => {
    outside.connectionsByUserRef.usr_ana.push({ ...connectionOf('ana'), id: 'con_ana_2', extensions: { nylas: { grant_id: 'grant_ana_2' } } })
    outside.grantIdsByUserRef.usr_ana.push('grant_ana_2')
    outside.mailsByGrantId.grant_ana_2 = [mailOf('mail_1', 'old')]
    await callAction(database, ana, 'mailbox.list', {}, outside.fetch)

    const { runs } = await runSchedule()
    expect(runs.map((run) => [run.task.id, run.body.stored_count])).toEqual([[`history:con_ana_2:${HELENE}`, 1]])
  })

  it('only reads the address added to a contact, not the ones it already had', async () => {
    await callAction(database, ana, 'contact.update', { id: 1, emails: ['h.lefevre@fabrikam.com', HELENE] })
    const { runs } = await runSchedule()
    expect(runs.map((run) => run.task.payload)).toEqual([
      { grant_id: 'grant_ana', emails: ['h.lefevre@fabrikam.com'] },
      { grant_id: 'grant_ben', emails: ['h.lefevre@fabrikam.com'] },
    ])
    // The order the person gave is kept.
    expect((await callAction(database, ana, 'contact.get', { id: 1 })).body.contact.emails).toEqual(['h.lefevre@fabrikam.com', HELENE])
  })

  it('goes on page by page, and starts a page again after a stop without a duplicate', async () => {
    outside.mailsPerPage = 2
    outside.mailsByGrantId.grant_ana = [1, 2, 3, 4, 5].map((index) => mailOf(`mail_${index}`, `old-${index}`, { date: 1_795_000_000 + index }))
    const firstPayload = { grant_id: 'grant_ana', emails: [HELENE] }
    const runPage = (payload: typeof firstPayload) => callAction(database, taskCallerFor('usr_ana'), 'internal.sync_history', payload, outside.fetch)

    const firstRun = await runPage(firstPayload)
    const secondPayload = JSON.parse(firstRun.headers.get('X-Apigami-Continue')!)
    expect(secondPayload).toEqual({ ...firstPayload, page_token: '2' })
    await runPage(secondPayload)
    // The run of the second page stopped before Apigami read its answer: the task runs that page again.
    outside.waitingTasks.push({ queue: 'message_history', id: 'history:con_ana', action: 'internal.sync_history', user_ref: 'usr_ana', payload: secondPayload })
    const runs = await runWaitingTasks(database, outside)

    expect(runs.map((run) => [run.status, run.headers.has('X-Apigami-Continue')])).toEqual([[200, true], [200, false]])
    expect(await Promise.all(['messages', 'message_copies', 'messages_search'].map(countOf))).toEqual([5, 5, 5])
  })

  it('stores what came and asks to run again later while the mailbox is still being read', async () => {
    outside.isIndexComplete = false
    outside.mailsByGrantId.grant_ana = [mailOf('mail_1', 'old')]
    const { status, headers, body } = await callAction(
      database, taskCallerFor('usr_ana'), 'internal.sync_history', { grant_id: 'grant_ana', emails: [HELENE] }, outside.fetch,
    )
    expect([status, headers.get('Retry-After'), body]).toEqual([503, '1800', { stored_count: 1 }])
  })

  it('waits, with no failure counted, when Mails et agenda is busy or down', async () => {
    const busy = () => new Response('slow down', { status: 429, headers: { 'Retry-After': '30' } })
    const down = () => new Response('bad gateway', { status: 502 })
    const runPage = (answer: () => Response) => callAction(
      database, taskCallerFor('usr_ana'), 'internal.sync_history', { grant_id: 'grant_ana', emails: [HELENE] }, answer,
    )
    const [busyRun, downRun] = [await runPage(busy), await runPage(down)]
    expect([busyRun.status, busyRun.headers.get('Retry-After')]).toEqual([503, '30'])
    expect([downRun.status, downRun.headers.get('Retry-After')]).toEqual([503, '60'])
  })

  it('never copies the mailbox of a member whose address a contact holds', async () => {
    outside.mailsByGrantId.grant_ben = [
      mailOf('mail_private', 'payslip', { from: [{ email: 'payroll@northwind.com', name: null }], to: [{ email: 'ben@contoso.com', name: null }] }),
      mailOf('mail_shared', 'quote', { to: [{ email: 'ben@contoso.com', name: null }] }),
    ]
    await callAction(database, ana, 'contact.create', { name: 'Ben Okafor', emails: ['ben@contoso.com'] })

    const { runs } = await runSchedule()
    expect(runs).toEqual([])
    // The same mailbox read for a contact outside the team: the mail to Ben alone is still not kept.
    await callAction(database, taskCallerFor('usr_ben'), 'internal.sync_history', { grant_id: 'grant_ben', emails: [HELENE, 'ben@contoso.com'] }, outside.fetch)
    const { results } = await database.prepare('select message_key from messages').all()
    expect(results).toEqual([{ message_key: '<quote@fabrikam.com>' }])
  })

  it('reads the address of a detached mailbox like any other, until the mailbox is active again', async () => {
    const BEN_AT_HOME = 'ben.okafor@northwind.com'
    await callAction(database, ana, 'contact.create', { name: 'Ben at home', emails: [BEN_AT_HOME] })
    await runSchedule()
    const secondMailbox = { ...connectionOf('ben'), id: 'con_ben_2', account: { id: BEN_AT_HOME, name: null }, extensions: { nylas: { grant_id: 'grant_ben_2' } } }
    const receiveState = (status: string, updatedAt: string) => callAction(database, eventCaller, 'internal.receive_connection_event', {
      type: 'connection.updated', app_id: MAIL_APP_ID, user_ref: 'usr_ben',
      data: { ...secondMailbox, status, updated_at: updatedAt },
    }, outside.fetch)
    const historyOfAddress = async () => (await callAction(database, ana, 'contact.list_messages', { contact_id: 2 })).body.contact_emails[0].history
    outside.mailsByGrantId.grant_ana = [mailOf('mail_1', 'lunch', { from: [{ email: BEN_AT_HOME, name: null }] })]

    await receiveState('active', '2026-11-02T10:00:00.000Z')
    expect(await historyOfAddress()).toBe('team_address')

    await receiveState('revoked', '2026-11-03T10:00:00.000Z')
    expect(await historyOfAddress()).toBe('pending')
    const { runs } = await runSchedule()
    expect(runs.map((run) => [run.task.id, run.body.stored_count])).toEqual([
      [`history:con_ana:${BEN_AT_HOME}`, 1],
      [`history:con_ben:${BEN_AT_HOME}`, 0],
    ])

    await receiveState('active', '2026-11-04T10:00:00.000Z')
    expect(await historyOfAddress()).toBe('team_address')
    expect((await callAction(database, cronCaller, 'internal.purge', {})).body.purged_message_count).toBe(1)
  })
})

describe('contact.list_messages', () => {
  it('groups the mails by conversation, the latest conversation first and each from its oldest mail', async () => {
    const replyHeaders = (key: string) => [{ name: 'Message-ID', value: `<${key}@fabrikam.com>` }, { name: 'References', value: '<quote@fabrikam.com>' }]
    await receiveMail('ana', mailOf('mail_3', 'quote-reply', { date: 1_795_000_300, subject: 'Re: Quote for March', headers: replyHeaders('quote-reply') }))
    await receiveMail('ana', mailOf('mail_2', 'invoice', { date: 1_795_000_200, subject: 'Invoice' }))
    await receiveMail('ana', mailOf('mail_1', 'quote', { date: 1_795_000_100 }))

    const firstPage = (await callAction(database, ana, 'contact.list_messages', { contact_id: 1, limit: 1 })).body
    expect(firstPage.threads.map((thread: { messages: { subject: string }[] }) => thread.messages.map((message) => message.subject)))
      .toEqual([['Quote for March', 'Re: Quote for March']])
    const secondPage = (await callAction(database, ana, 'contact.list_messages', { contact_id: 1, limit: 1, cursor: firstPage.next_cursor })).body
    expect(secondPage.threads.map((thread: { thread_key: string }) => thread.thread_key)).toEqual(['<invoice@fabrikam.com>'])
    expect(secondPage.next_cursor).toBeNull()
  })

  it('says who can reply: the members who hold the mail in an active mailbox', async () => {
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    const canReply = async (caller: typeof ana) => (await callAction(database, caller, 'contact.list_messages', { contact_id: 1 })).body.threads[0].messages[0].can_reply
    expect([await canReply(ana), await canReply(ben)]).toEqual([true, false])
  })

  it('answers the start of each mail, so that a page of long mails stays under the 64 KiB of a tool, and message.get the whole', async () => {
    const longText = 'word '.repeat(MESSAGE_TEXT_MAX_LENGTH / 5)
    for (let thread = 0; thread < MESSAGE_THREAD_PAGE_SIZE; thread += 1) {
      for (let mail = 0; mail < 5; mail += 1) {
        const headers = [{ name: 'Message-ID', value: `<${thread}-${mail}@fabrikam.com>` }, { name: 'References', value: `<${thread}-0@fabrikam.com>` }]
        await receiveMail('ana', mailOf(`mail_${thread}_${mail}`, `${thread}-${mail}`, { body: longText, headers }))
      }
    }
    const { body } = await callAction(database, ana, 'contact.list_messages', { contact_id: 1 })
    expect(body.threads.flatMap((thread: { messages: unknown[] }) => thread.messages)).toHaveLength(50)
    expect(body.threads[0].messages[0].body_excerpt).toHaveLength(MESSAGE_EXCERPT_MAX_LENGTH)
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(64 * 1024)
    expect((await callAction(database, ana, 'message.get', { id: 1 })).body.message.body_text).toBe(longText.trim())
  })

  it('says of each address whether its mails are kept: never for an address of the team, after the next schedule for a new one', async () => {
    // Ana tries the CRM with her own address, Ben's mailbox address, and one real correspondent.
    await callAction(database, ana, 'contact.create', { name: 'Ana herself', emails: ['ana@contoso.com', 'ben@contoso.com', 'new@fabrikam.com'] })
    const contactEmails = async (contactId: number) => (await callAction(database, ana, 'contact.list_messages', { contact_id: contactId })).body.contact_emails

    expect(await contactEmails(2)).toEqual([
      { email: 'ana@contoso.com', history: 'team_address' },
      { email: 'ben@contoso.com', history: 'team_address' },
      { email: 'new@fabrikam.com', history: 'pending' },
    ])
    await runSchedule()
    expect((await contactEmails(2))[2]).toEqual({ email: 'new@fabrikam.com', history: 'queued' })
    expect(await contactEmails(1)).toEqual([{ email: HELENE, history: 'queued' }])
  })

  it('refuses an unknown contact and a cursor it never answered', async () => {
    expect((await callAction(database, ana, 'contact.list_messages', { contact_id: 99 })).status).toBe(404)
    expect((await callAction(database, ana, 'contact.list_messages', { contact_id: 1, cursor: 'x' })).status).toBe(400)
  })
})

describe('message.get', () => {
  it('answers the HTML as received, and none for a mail in plain text', async () => {
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    // Plain text that quotes an address between angle brackets is not HTML.
    const plainText = 'See you at 3 < 4 pm.\n\nOn 3 Nov, Ana <ana@contoso.com> wrote:\n> Tuesday?'
    await receiveMail('ana', mailOf('mail_2', 'plain', { body: plainText }))
    expect((await callAction(database, ana, 'message.get', { id: 1, include_html: true })).body.message.body_html).toContain('<p>Bonjour Ana,</p>')
    expect((await callAction(database, ana, 'message.get', { id: 2, include_html: true })).body.message).toMatchObject({ body_html: null, has_html: false, body_text: plainText })
    expect((await callAction(database, ana, 'message.get', { id: 3 })).status).toBe(404)
  })

  it('stays under the 64 KiB of a tool for the longest mail, whose HTML and whole text only the page asks for', async () => {
    const paragraph = `<p>${'word '.repeat(12)}</p>`
    const html = paragraph.repeat(Math.floor(MESSAGE_HTML_MAX_LENGTH / paragraph.length))
    await receiveMail('ana', mailOf('mail_1', 'long', { body: html }))
    const { body: asTool } = await callAction(database, ana, 'message.get', { id: 1 })
    expect(asTool.message).toMatchObject({ has_html: true, body_html: null })
    expect(asTool.message.body_text).toHaveLength(MESSAGE_TEXT_MAX_LENGTH)
    expect(Buffer.byteLength(JSON.stringify(asTool))).toBeLessThan(64 * 1024)
    const { body: asPage } = await callAction(database, ana, 'message.get', { id: 1, include_html: true })
    expect(asPage.message.body_html).toBe(html)
    expect(Buffer.byteLength(JSON.stringify(asPage))).toBeGreaterThan(64 * 1024)

    // The limit counts bytes: the same length in a script of three bytes a character is cut for a tool only.
    const wideText = '漢字かな'.repeat(MESSAGE_TEXT_MAX_LENGTH / 4)
    await receiveMail('ana', mailOf('mail_2', 'wide', { body: wideText }))
    const { body: wideAsTool } = await callAction(database, ana, 'message.get', { id: 2 })
    expect(wideText.startsWith(wideAsTool.message.body_text)).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(wideAsTool))).toBeLessThan(64 * 1024)
    expect((await callAction(database, ana, 'message.get', { id: 2, include_html: true })).body.message.body_text).toBe(wideText)
  })
})

describe('message.reply', () => {
  const reply = (caller: typeof ana) => callAction(
    database, caller, 'message.reply', { message_id: 1, body: ' Merci Hélène, c\'est noté. ', idempotency_key: 'reply-key-1' }, outside.fetch,
  )

  it('sends plain text to the sender from the caller\'s copy, once for two calls under the same key', async () => {
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    const [firstAnswer, secondAnswer] = [await reply(ana), await reply(ana)]

    expect(outside.sentMails).toEqual([{
      grant_id: 'grant_ana',
      idempotency_key: 'reply-key-1',
      body: {
        to: [{ email: HELENE, name: 'Hélène Lefèvre' }], subject: 'Re: Quote for March', body: 'Merci Hélène, c\'est noté.',
        reply_to_message_id: 'mail_1', is_plaintext: true,
      },
    }])
    expect(firstAnswer.body.message).toMatchObject({ id: 2, thread_key: '<quote@fabrikam.com>', body_excerpt: 'Merci Hélène, c\'est noté.', can_reply: true })
    expect(secondAnswer.body).toEqual(firstAnswer.body)
    expect(await countOf('messages')).toBe(2)
  })

  it('answers that the reply left when the mail sent cannot be read back, so that nobody sends it twice', async () => {
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    const failingReadBack: typeof outside.fetch = (request, caller) => (
      request.method === 'GET' && request.url.includes('/messages/sent-') ? new Response('slow down', { status: 429 }) : outside.fetch(request, caller)
    )
    const { status, body } = await callAction(
      database, ana, 'message.reply', { message_id: 1, body: 'Merci', idempotency_key: 'reply-key-2' }, failingReadBack,
    )
    expect([status, body, outside.sentMails.length]).toEqual([200, { message: null }, 1])
  })

  it('refuses a member who holds the mail in no active mailbox', async () => {
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    expect((await reply(ben)).status).toBe(409)
    expect(outside.sentMails).toEqual([])
  })
})

describe('message.send', () => {
  const newMail = { contact_id: 1, to: HELENE, connection_id: 'con_ana', subject: 'Quote for April', body: ' Bonjour Hélène, voici le devis. ', idempotency_key: 'send-key-1' }
  const send = (caller: typeof ana, fields: Partial<typeof newMail> = {}) => (
    callAction(database, caller, 'message.send', { ...newMail, ...fields }, outside.fetch)
  )

  it('sends a new plain-text mail to an address of the contact, once for two calls under the same key, and stores it', async () => {
    const [firstAnswer, secondAnswer] = [await send(ana), await send(ana)]

    expect(outside.sentMails).toEqual([{
      grant_id: 'grant_ana',
      idempotency_key: 'send-key-1',
      body: { to: [{ email: HELENE, name: 'Hélène Lefèvre' }], subject: 'Quote for April', body: 'Bonjour Hélène, voici le devis.', is_plaintext: true },
    }])
    expect(firstAnswer.body.message).toMatchObject({ id: 1, subject: 'Quote for April', to: [{ email: HELENE }], can_reply: true })
    expect(secondAnswer.body).toEqual(firstAnswer.body)
    expect((await callAction(database, ben, 'contact.list_messages', { contact_id: 1 })).body.threads).toHaveLength(1)
  })

  it('refuses an address that is not one of the contact, or that is a team member\'s', async () => {
    await callAction(database, ana, 'contact.create', { name: 'Ben as a contact', emails: ['ben@contoso.com'] })
    const answers = [await send(ana, { to: 'stranger@fabrikam.com' }), await send(ana, { contact_id: 2 }), await send(ana, { contact_id: 2, to: 'ben@contoso.com' })]
    expect(answers.map((answer) => answer.status)).toEqual([400, 400, 400])
    expect(outside.sentMails).toEqual([])
  })

  it('refuses the mailbox of another member, and one that is no longer active', async () => {
    expect((await send(ana, { connection_id: 'con_ben' })).status).toBe(409)
    await database.prepare(`update member_mailboxes set status = 'revoked' where connection_id = 'con_ana'`).run()
    expect((await send(ana)).status).toBe(409)
    expect(outside.sentMails).toEqual([])
  })
})

describe('the daily purge of the mails', () => {
  const purge = async () => (await callAction(database, cronCaller, 'internal.purge', {})).body.purged_message_count

  it('erases the mails of an address removed from its contact, and leaves the others', async () => {
    await callAction(database, ana, 'contact.create', { name: 'Jean-Pierre O\'Neil', emails: ['jp@fabrikam.com'] })
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    await receiveMail('ana', mailOf('mail_2', 'other', { from: [{ email: 'jp@fabrikam.com', name: null }] }))
    expect(await purge()).toBe(0)

    await callAction(database, ana, 'contact.update', { id: 1, emails: [] })
    expect((await callAction(database, ana, 'contact.list_messages', { contact_id: 1 })).body.threads).toEqual([])
    expect(await purge()).toBe(1)
    expect(await Promise.all(['messages', 'message_copies', 'message_addresses', 'messages_search'].map(countOf))).toEqual([1, 1, 2, 1])
  })

  it('erases what only a person removed from the team held', async () => {
    await receiveMail('ana', mailOf('mail_ana', 'shared'))
    await receiveMail('ben', mailOf('mail_ben', 'shared'))
    await receiveMail('ben', mailOf('mail_ben_2', 'only-ben'))

    await callAction(database, ana, 'person.remove', { id: 2 })
    expect(await Promise.all(['member_mailboxes', 'message_copies'].map(countOf))).toEqual([1, 1])
    expect(await purge()).toBe(1)
    const { results } = await database.prepare('select message_key from messages').all()
    expect(results).toEqual([{ message_key: '<shared@fabrikam.com>' }])
  })

  it('erases the mails of a contact as it erases the contact, and those of an address that joins the team', async () => {
    await callAction(database, ana, 'contact.create', { name: 'Jean-Pierre O\'Neil', emails: ['jp@fabrikam.com'] })
    await receiveMail('ana', mailOf('mail_1', 'quote'))
    await receiveMail('ana', mailOf('mail_2', 'other', { from: [{ email: 'jp@fabrikam.com', name: null }] }))

    await callAction(database, ana, 'person.invite', { email: 'jp@fabrikam.com' })
    expect(await purge()).toBe(1)
    await callAction(database, ana, 'contact.delete', { ids: [1] })
    await database.prepare("update contacts set deleted_at = '2026-01-01T00:00:00.000Z' where id = 1").run()
    const { body } = await callAction(database, cronCaller, 'internal.purge', {})
    expect(body).toEqual({ purged_contact_count: 1, purged_message_count: 1 })
    expect(await Promise.all(['messages', 'messages_search'].map(countOf))).toEqual([0, 0])
  })
})
