// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatInstant } from '@/client/lib/dates'
import { queryClient } from '@/client/query-client'
import type { ActionInput, ActionOutput } from '@/shared/actions'
import type { Message } from '@/shared/messages'
import { ContactMessages } from './ContactMessages'

const messageOf = (id: number, fields: Partial<Message>): Message => ({
  id,
  thread_key: '<quote@contoso.com>',
  subject: 'Quote',
  from: { email: 'ada@contoso.com', name: 'Ada Lovelace' },
  to: [{ email: 'grace@contoso.com', name: null }],
  cc: [],
  sent_at: '2026-11-03T09:00:00.000Z',
  body_excerpt: `Text of mail ${id}`,
  has_html: false,
  can_reply: true,
  ...fields,
})

// A server that answers two conversations, the latest first, then an older one behind the cursor.
let threadsOnServer: { thread_key: string; messages: Message[] }[]
let mailboxesOnServer: { connection_id: string; email: string; status: string }[]
let contactEmailsOnServer: ActionOutput<'contact.list_messages'>['contact_emails']
let replyInputs: ActionInput<'message.reply'>[]
let refuseNextReplyWith: { status: number; body: { error: string; message: string } } | null
let sendInputs: ActionInput<'message.send'>[]

beforeEach(() => {
  threadsOnServer = [
    {
      thread_key: '<quote@contoso.com>',
      messages: [
        messageOf(1, { sent_at: '2026-11-03T09:00:00.000Z' }),
        messageOf(2, { sent_at: '2026-11-04T16:30:00.000Z', subject: 'Re: Quote', has_html: true }),
      ],
    },
    { thread_key: '<hello@contoso.com>', messages: [messageOf(3, { thread_key: '<hello@contoso.com>', subject: 'Hello', sent_at: '2026-11-01T08:00:00.000Z' })] },
    { thread_key: '<old@contoso.com>', messages: [messageOf(4, { thread_key: '<old@contoso.com>', subject: 'Older', can_reply: false })] },
  ]
  mailboxesOnServer = [{ connection_id: 'con_1', email: 'grace@contoso.com', status: 'active' }]
  contactEmailsOnServer = [{ email: 'ada@contoso.com', history: 'queued' }]
  replyInputs = []
  refuseNextReplyWith = null
  sendInputs = []
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('apigami', {
    ready: async () => {},
    call: async (action: string, input: { cursor?: string; id?: number; include_html?: boolean }) => {
      if (action === 'mailbox.list') return { mailboxes: mailboxesOnServer }
      if (action === 'contact.list_messages') {
        return input.cursor
          ? { threads: threadsOnServer.slice(2), contact_emails: contactEmailsOnServer, next_cursor: null }
          : { threads: threadsOnServer.slice(0, 2), contact_emails: contactEmailsOnServer, next_cursor: threadsOnServer.length > 2 ? 'after-2' : null }
      }
      if (action === 'message.get') {
        const message = threadsOnServer.flatMap((thread) => thread.messages).find((candidate) => candidate.id === input.id)
        if (!message?.has_html || !input.include_html) return { message: { ...message, body_text: `Whole text of mail ${input.id}`, body_html: null } }
        return { message: { ...message, body_text: '', body_html: '<p onclick="steal()">Hello <a href="https://contoso.com">link</a></p><script>steal()</script>' } }
      }
      if (action === 'message.send') {
        const sendInput = input as unknown as ActionInput<'message.send'>
        sendInputs.push(sendInput)
        if (sendInputs.length === 1) throw Object.assign(new Error('refused'), { status: 503, body: { error: 'temporarily_unavailable', message: 'Mails et agenda cannot answer for now: try again in a moment.' } })
        const sent = messageOf(20 + sendInputs.length, { thread_key: `<new-${sendInputs.length}@contoso.com>`, subject: sendInput.subject, body_excerpt: sendInput.body })
        threadsOnServer.unshift({ thread_key: sent.thread_key, messages: [sent] })
        return { message: sent }
      }
      if (action !== 'message.reply') throw new Error(`unexpected action ${action}`)
      const replyInput = input as ActionInput<'message.reply'>
      replyInputs.push(replyInput)
      if (refuseNextReplyWith) {
        const refusal = refuseNextReplyWith
        refuseNextReplyWith = null
        throw Object.assign(new Error('refused'), refusal)
      }
      const reply = messageOf(10 + replyInputs.length, { from: { email: 'grace@contoso.com', name: 'Grace' }, body_excerpt: replyInput.body })
      threadsOnServer[0]!.messages.push(reply)
      return { message: reply }
    },
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
})

const user = userEvent.setup()

const openMessages = async (address = '/contacts/7') => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[address]}>
        <ContactMessages contactId={7} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Loading emails…')).toBeNull())
}

const threadItems = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.closest('li')!)

it('lists the conversations in the order answered, the first one open with its mails from the oldest to the latest', async () => {
  await openMessages()

  const [firstThread, secondThread] = threadItems()
  expect(within(firstThread!).getByRole('heading').textContent).toContain('Re: Quote')
  expect(within(firstThread!).getByRole('heading').textContent).toContain('2 emails')
  expect(within(secondThread!).getByRole('heading').textContent).toContain('Hello')
  expect(within(secondThread!).getByRole('button', { name: /Hello/ }).getAttribute('aria-expanded')).toBe('false')

  // Who wrote, when in the reader's own time zone, and to whom once the mail is open.
  const mails = within(firstThread!).getAllByRole('listitem')
  expect(mails.map((mail) => within(mail).getByRole('time').textContent)).toEqual([
    formatInstant('2026-11-03T09:00:00.000Z'),
    formatInstant('2026-11-04T16:30:00.000Z'),
  ])
  expect(mails[1]!.textContent).toContain('Ada Lovelace')
  expect(mails[1]!.textContent).toContain('to grace@contoso.com')
})

it('shows the HTML of a mail in a frame that runs no script, and the text of a mail without HTML', async () => {
  await openMessages()

  const frame = await screen.findByTitle<HTMLIFrameElement>('Email from Ada Lovelace')
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin allow-popups allow-popups-to-escape-sandbox')
  expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts')
  // The policy and the link target come before anything the mail wrote.
  expect(frame.srcdoc).toMatch(/^<meta http-equiv="Content-Security-Policy" content="default-src 'none'[^"]*"><base target="_blank">/)
  expect(frame.srcdoc).toContain('<a href="https://contoso.com">link</a>')
  // Nothing of the mail is in the page itself.
  expect(document.querySelector('[onclick], script')).toBeNull()

  await user.click(screen.getByRole('button', { name: /Text of mail 1/ }))
  expect(await screen.findByText('Whole text of mail 1', { selector: 'p' })).toBeTruthy()
})

it('reads the older conversations on "Load more"', async () => {
  await openMessages()
  await user.click(screen.getByRole('button', { name: 'Load more' }))

  await screen.findByRole('button', { name: /Older/ })
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
})

it('opens on the mail named in the address, read from a later page when the first does not hold it', async () => {
  await openMessages('/contacts/7#message-4')

  const olderThread = await screen.findByRole('button', { name: /Older/ })
  expect(olderThread.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByRole('button', { name: /Re: Quote/ }).getAttribute('aria-expanded')).toBe('false')
  expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  // Nobody replies to a conversation their own mailbox does not hold.
  expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull()
  expect(screen.getByText(/not in a mailbox of yours/)).toBeTruthy()
})

it('says there is no email, and points to Connectors only when the person has no active mailbox', async () => {
  threadsOnServer = []
  await openMessages()
  expect(await screen.findByText('No emails found with this contact.')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Connectors' })).toBeNull()

  // An address whose history the schedule has not queued yet.
  cleanup()
  queryClient.clear()
  contactEmailsOnServer = [{ email: 'ada@contoso.com', history: 'pending' }]
  await openMessages()
  expect(await screen.findByText('No emails yet. Past emails with this contact arrive within five minutes.')).toBeTruthy()

  cleanup()
  queryClient.clear()
  mailboxesOnServer = [{ connection_id: 'con_1', email: 'grace@contoso.com', status: 'revoked' }]
  await openMessages()
  expect((await screen.findByRole('link', { name: 'Connectors' })).getAttribute('href')).toBe('/settings/connectors')
})

it('says why a contact holding only addresses of the team has no email, and names the one ignored beside others', async () => {
  threadsOnServer = []
  contactEmailsOnServer = [{ email: 'grace@contoso.com', history: 'team_address' }]
  await openMessages()
  expect(screen.getByText("grace@contoso.com is a team member's address, and the CRM does not copy a teammate's mailbox. Add the address of someone outside the team to see their emails.")).toBeTruthy()
  expect(screen.queryByText(/No emails/)).toBeNull()

  cleanup()
  queryClient.clear()
  threadsOnServer = [{ thread_key: '<hello@contoso.com>', messages: [messageOf(3, { thread_key: '<hello@contoso.com>', subject: 'Hello' })] }]
  contactEmailsOnServer = [{ email: 'ada@contoso.com', history: 'queued' }, { email: 'grace@contoso.com', history: 'team_address' }]
  await openMessages()
  expect(screen.getByRole('button', { name: /Hello/ })).toBeTruthy()
  expect(screen.getByText("grace@contoso.com is a team member's address: its emails are not kept.")).toBeTruthy()
})

it('shows the refusal of the server with a way to try again', async () => {
  vi.stubGlobal('apigami', {
    ready: async () => {},
    call: async () => { throw Object.assign(new Error('refused'), { status: 500, body: { error: 'internal_error', message: 'The emails could not be read.' } }) },
  })
  await openMessages()

  expect(screen.getByRole('alert').textContent).toBe('The emails could not be read.')
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
})

it('sends a reply under one key per draft, keeps what was typed when it is refused, and shows the reply in the thread', async () => {
  await openMessages()
  await user.click(screen.getByRole('button', { name: 'Reply' }))
  const replyField = () => screen.getByLabelText<HTMLTextAreaElement>('Reply to Ada Lovelace')

  // An empty reply is refused here, with the sentence of the shared schema, and nothing is sent.
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect(screen.getByRole('alert').textContent).toBe('Write a reply.')
  expect(replyInputs).toEqual([])

  refuseNextReplyWith = { status: 409, body: { error: 'conflict', message: 'Your mailbox no longer holds this email.' } }
  await user.type(replyField(), 'Thank you, Ada.')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Your mailbox no longer holds this email.')
  expect(replyField().value).toBe('Thank you, Ada.')

  await user.click(screen.getByRole('button', { name: 'Send' }))
  // The reply closes, and the thread read again holds the mail sent.
  await screen.findByText('Thank you, Ada.', { selector: 'p' })
  expect(screen.queryByLabelText('Reply to Ada Lovelace')).toBeNull()

  // Both attempts replied to the latest mail of the thread, under the same key.
  expect(replyInputs).toHaveLength(2)
  expect(replyInputs.map((input) => [input.message_id, input.body])).toEqual([[2, 'Thank you, Ada.'], [2, 'Thank you, Ada.']])
  expect(replyInputs[0]!.idempotency_key).toBe(replyInputs[1]!.idempotency_key)

  // Another reply is another draft, with a key of its own.
  await user.click(screen.getByRole('button', { name: 'Reply' }))
  await user.type(screen.getByLabelText('Reply to Grace'), 'One more thing.')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(replyInputs).toHaveLength(3))
  expect(replyInputs[2]!.idempotency_key).not.toBe(replyInputs[0]!.idempotency_key)
})

it('writes a new email under one key per draft, keeps what was typed when it is refused, and shows the email sent', async () => {
  mailboxesOnServer.push({ connection_id: 'con_2', email: 'grace@fabrikam.com', status: 'active' }, { connection_id: 'con_3', email: 'old@contoso.com', status: 'revoked' })
  contactEmailsOnServer = [{ email: 'ada@contoso.com', history: 'queued' }, { email: 'teammate@contoso.com', history: 'team_address' }]
  await openMessages()
  await user.click(await screen.findByRole('button', { name: 'New email' }))
  const form = () => within(screen.getByRole('form', { name: 'New email' }))

  // The one address outside the team is shown, not chosen; the active mailboxes are a list, the first one chosen.
  expect(form().getByLabelText('To').textContent).toBe('ada@contoso.com')
  expect(form().getByLabelText('From').textContent).toContain('grace@contoso.com')

  await user.click(form().getByRole('button', { name: 'Send' }))
  expect(form().getByRole('alert').textContent).toBe('Write a subject.')
  expect(sendInputs).toEqual([])

  await user.type(form().getByLabelText('Subject'), 'Quote for April')
  await user.type(form().getByLabelText('Message'), 'Hello Ada.')
  await user.click(form().getByRole('button', { name: 'Send' }))
  expect((await form().findByRole('alert')).textContent).toBe('Mails et agenda cannot answer for now: try again in a moment.')
  expect(form().getByLabelText<HTMLInputElement>('Subject').value).toBe('Quote for April')
  expect(form().getByLabelText<HTMLTextAreaElement>('Message').value).toBe('Hello Ada.')

  await user.click(form().getByRole('button', { name: 'Send' }))
  // The form closes, and the list read again opens on the email sent.
  await waitFor(() => expect(screen.queryByRole('form', { name: 'New email' })).toBeNull())
  expect(within(threadItems()[0]!).getByRole('heading').textContent).toContain('Quote for April')

  const { idempotency_key: firstKey, ...firstInput } = sendInputs[0]!
  expect(firstInput).toEqual({ contact_id: 7, to: 'ada@contoso.com', connection_id: 'con_1', subject: 'Quote for April', body: 'Hello Ada.' })
  expect(sendInputs[1]).toEqual(sendInputs[0])

  // Another email is another draft, with a key of its own.
  await user.click(screen.getByRole('button', { name: 'New email' }))
  await user.type(form().getByLabelText('Subject'), 'One more thing')
  await user.type(form().getByLabelText('Message'), 'Forgot this.')
  await user.click(form().getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sendInputs).toHaveLength(3))
  expect(sendInputs[2]!.idempotency_key).not.toBe(firstKey)
})

it('leads to Connectors without an active mailbox, and offers no new email to a contact with only team addresses', async () => {
  mailboxesOnServer = []
  await openMessages()
  expect((await screen.findByRole('link', { name: 'New email' })).getAttribute('href')).toBe('/settings/connectors')
  cleanup()
  queryClient.clear()

  mailboxesOnServer = [{ connection_id: 'con_1', email: 'grace@contoso.com', status: 'active' }]
  contactEmailsOnServer = [{ email: 'teammate@contoso.com', history: 'team_address' }]
  await openMessages()
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  expect(screen.queryByRole('button', { name: 'New email' })).toBeNull()
})
