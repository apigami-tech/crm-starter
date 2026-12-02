import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { actionQuery, api, errorMessageOf } from '@/client/api'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Input } from '@/client/components/ui/input'
import { Label } from '@/client/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/client/components/ui/select'
import { Textarea } from '@/client/components/ui/textarea'
import { formatInstant } from '@/client/lib/dates'
import type { ActionInput, ActionOutput } from '@/shared/actions'
import type { Mailbox } from '@/shared/mailboxes'
import { messageReplyInputSchema, messageSendInputSchema, type Message } from '@/shared/messages'

type Thread = ActionOutput<'contact.list_messages'>['threads'][number]
type Participant = Message['from']

const participantLabel = (participant: Participant) => participant.name ?? participant.email

// Written before the mail in the frame's document, so that it applies to all of it: no script and nothing
// fetched from the network, a tracking pixel included; every link opens a new tab, never the frame. An image
// the policy blocks is hidden rather than drawn broken.
const MAIL_FRAME_HEAD = [
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
  '<base target="_blank">',
  '<style>body{margin:0;padding:8px 12px;font:14px/1.5 system-ui,sans-serif;color:#1c1c1c;overflow-wrap:anywhere}img{max-width:100%;height:auto}img:not([src^="data:"]){display:none}</style>',
].join('')

// The HTML of a mail is whatever a stranger sent: it is shown in a frame that runs no script, and never
// inserted in the page. allow-same-origin only lets this page measure the document to size the frame.
const MessageHtmlFrame = (props: { title: string; html: string }) => {
  const [heightPx, setHeightPx] = useState(120)
  return (
    <iframe
      title={props.title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={MAIL_FRAME_HEAD + props.html}
      style={{ height: heightPx }}
      className="w-full rounded-md border bg-white"
      onLoad={(event) => {
        const frameDocument = event.currentTarget.contentDocument
        if (frameDocument) setHeightPx(frameDocument.documentElement.scrollHeight)
      }}
    />
  )
}

// The list answers the start of a mail, which shows at once and stays if the rest cannot be read; the whole
// mail replaces it when it arrives, as its HTML when it has one.
const MessageBody = ({ message }: { message: Message }) => {
  const wholeMessage = useQuery(actionQuery('message.get', { id: message.id, include_html: true })).data?.message
  return wholeMessage?.body_html
    ? <MessageHtmlFrame title={`Email from ${participantLabel(message.from)}`} html={wholeMessage.body_html} />
    : <p className="max-w-[70ch] wrap-anywhere whitespace-pre-wrap">{wholeMessage?.body_text ?? message.body_excerpt}</p>
}

const MessageItem = (props: { message: Message; isInitiallyOpen: boolean; isLinked: boolean }) => {
  const { message } = props
  const [isOpen, setIsOpen] = useState(props.isInitiallyOpen)
  const item = useRef<HTMLLIElement>(null)
  // The mail the search palette opened is brought into view once, when it first shows.
  useEffect(() => { if (props.isLinked) item.current?.scrollIntoView({ block: 'start' }) }, [props.isLinked])

  return (
    <li ref={item} className="flex scroll-mt-2 flex-col gap-2 border-t py-2 first:border-t-0">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-baseline gap-2 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="shrink-0 font-medium">{participantLabel(message.from)}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {isOpen ? `to ${[...message.to, ...message.cc].map(participantLabel).join(', ')}` : message.body_excerpt.slice(0, 200)}
        </span>
        <time dateTime={message.sent_at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatInstant(message.sent_at)}
        </time>
      </button>
      {isOpen && <MessageBody message={message} />}
    </li>
  )
}

/** A reply being written: mounted when the person opens it, unmounted once it is sent or cancelled. */
const ReplyForm = (props: { message: Message; onSent: (sent: ActionOutput<'message.reply'>) => void; onCancel: () => void }) => {
  // Made once per draft and sent with each attempt: a mailbox that honours it sends a retried reply once.
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [body, setBody] = useState('')
  const [invalidBodyMessage, setInvalidBodyMessage] = useState<string>()
  const sendReply = useMutation({
    mutationFn: (validBody: string) =>
      api('message.reply', { message_id: props.message.id, body: validBody, idempotency_key: idempotencyKey }),
    onSuccess: props.onSent,
  })
  const errorMessage = invalidBodyMessage ?? (sendReply.isError ? errorMessageOf(sendReply.error) : undefined)

  const send = () => {
    const validBody = messageReplyInputSchema.shape.body.safeParse(body)
    setInvalidBodyMessage(validBody.success ? undefined : validBody.error.issues[0]?.message)
    if (validBody.success) sendReply.mutate(validBody.data)
  }

  return (
    <form noValidate className="flex flex-col gap-1.5" onSubmit={(event) => { event.preventDefault(); send() }}>
      <Label htmlFor={`reply-to-${props.message.id}`}>Reply to {participantLabel(props.message.from)}</Label>
      <Textarea
        id={`reply-to-${props.message.id}`}
        rows={4}
        autoFocus
        value={body}
        aria-invalid={errorMessage !== undefined}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !sendReply.isPending) send() }}
      />
      {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={sendReply.isPending}>{sendReply.isPending ? 'Sending…' : 'Send'}</Button>
      </div>
    </form>
  )
}

// One address of a new mail: a list when there is a choice to make, the address alone otherwise.
const AddressField = (props: { id: string; label: string; addresses: { value: string; label: string }[]; value: string; onValueChange: (value: string) => void }) => (
  <>
    <Label htmlFor={props.id} className="text-muted-foreground">{props.label}</Label>
    {props.addresses.length > 1 ? (
      <Select items={props.addresses} value={props.value} onValueChange={(value) => { if (value !== null) props.onValueChange(value) }}>
        <SelectTrigger id={props.id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {props.addresses.map((address) => <SelectItem key={address.value} value={address.value}>{address.label}</SelectItem>)}
        </SelectContent>
      </Select>
    ) : (
      <output id={props.id} className="truncate">{props.addresses[0]?.label}</output>
    )}
  </>
)

/**
 * A new mail to the contact, outside any conversation: mounted when the person opens it, unmounted once it is
 * sent or cancelled. `recipientEmails` and `mailboxes` each hold at least one.
 */
const NewEmailForm = (props: {
  contactId: number
  recipientEmails: string[]
  mailboxes: Mailbox[]
  onSent: (sent: ActionOutput<'message.send'>) => void
  onCancel: () => void
}) => {
  // Made once per draft and sent with each attempt: a mailbox that honours it sends a retried mail once.
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [to, setTo] = useState(props.recipientEmails[0]!)
  const [connectionId, setConnectionId] = useState(props.mailboxes[0]!.connection_id)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [invalidField, setInvalidField] = useState<{ name: PropertyKey; message: string }>()
  const sendEmail = useMutation({ mutationFn: (input: ActionInput<'message.send'>) => api('message.send', input), onSuccess: props.onSent })
  const errorMessage = invalidField?.message ?? (sendEmail.isError ? errorMessageOf(sendEmail.error) : undefined)

  const send = () => {
    const input = messageSendInputSchema.safeParse({
      contact_id: props.contactId, to, connection_id: connectionId, subject, body, idempotency_key: idempotencyKey,
    })
    const issue = input.error?.issues[0]
    setInvalidField(issue && { name: issue.path[0]!, message: issue.message })
    if (input.success) sendEmail.mutate(input.data)
  }
  const sendOnCtrlEnter = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !sendEmail.isPending) send()
  }

  return (
    <form
      noValidate
      aria-label="New email"
      className="flex flex-col gap-2 rounded-md border p-3"
      onSubmit={(event) => { event.preventDefault(); send() }}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        <AddressField
          id="new-email-to" label="To" value={to} onValueChange={setTo}
          addresses={props.recipientEmails.map((email) => ({ value: email, label: email }))}
        />
        <AddressField
          id="new-email-from" label="From" value={connectionId} onValueChange={setConnectionId}
          addresses={props.mailboxes.map((mailbox) => ({ value: mailbox.connection_id, label: mailbox.email }))}
        />
        <Label htmlFor="new-email-subject" className="text-muted-foreground">Subject</Label>
        <Input
          id="new-email-subject"
          autoFocus
          value={subject}
          aria-invalid={invalidField?.name === 'subject'}
          onChange={(event) => setSubject(event.target.value)}
          onKeyDown={sendOnCtrlEnter}
        />
      </div>
      <Textarea
        aria-label="Message"
        rows={6}
        value={body}
        aria-invalid={invalidField?.name === 'body'}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={sendOnCtrlEnter}
      />
      {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={sendEmail.isPending}>{sendEmail.isPending ? 'Sending…' : 'Send'}</Button>
      </div>
    </form>
  )
}

const ConversationThread = (props: { thread: Thread; linkedMessageId: number | null; isInitiallyOpen: boolean }) => {
  const { messages } = props.thread
  const [isOpen, setIsOpen] = useState(props.isInitiallyOpen)
  const [isReplying, setIsReplying] = useState(false)
  const [isSentReplyMissing, setIsSentReplyMissing] = useState(false)
  // The server answers no thread without a mail.
  const latestMessage = messages.at(-1)!
  // A reply leaves from the caller's own copy of a mail: the latest one of the thread their mailbox holds.
  const messageToReplyTo = messages.findLast((message) => message.can_reply)

  return (
    <li className="rounded-md border">
      <h3>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
          className="flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{latestMessage.subject || '(no subject)'}</span>
            {messages.length > 1 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{messages.length} emails</span>}
            <time dateTime={latestMessage.sent_at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatInstant(latestMessage.sent_at)}
            </time>
          </span>
          {!isOpen && (
            <span className="truncate text-xs font-normal text-muted-foreground">
              {participantLabel(latestMessage.from)}: {latestMessage.body_excerpt.slice(0, 200)}
            </span>
          )}
        </button>
      </h3>
      {isOpen && (
        <div className="flex flex-col gap-2 border-t px-3 pb-3">
          <ol>
            {messages.map((message) => (
              <MessageItem
                key={message.id}
                message={message}
                isInitiallyOpen={message === latestMessage || message.id === props.linkedMessageId}
                isLinked={message.id === props.linkedMessageId}
              />
            ))}
          </ol>
          {isSentReplyMissing && (
            <p role="status" className="text-xs text-muted-foreground">Reply sent. It shows here once your mailbox has it.</p>
          )}
          {!messageToReplyTo ? (
            <p className="text-xs text-muted-foreground">This conversation is not in a mailbox of yours, so you cannot reply to it here.</p>
          ) : isReplying ? (
            <ReplyForm
              message={messageToReplyTo}
              onCancel={() => setIsReplying(false)}
              onSent={(sent) => { setIsReplying(false); setIsSentReplyMissing(sent.message === null) }}
            />
          ) : (
            <Button variant="outline" size="sm" className="self-start" onClick={() => setIsReplying(true)}>Reply</Button>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * The emails the team exchanged with a contact, in the contact's sheet and in the Gmail panel: conversations
 * from the latest to the oldest, each replied to in place, and a new email to write. `#message-<id>` in the
 * address opens on that mail.
 */
export const ContactMessages = ({ contactId }: { contactId: number }) => {
  const { hash } = useLocation()
  const linkedMessageId = hash.startsWith('#message-') ? Number(hash.slice('#message-'.length)) : null

  const list = useInfiniteQuery({
    queryKey: ['contact.list_messages', { contact_id: contactId }],
    queryFn: ({ pageParam }) => api('contact.list_messages', { contact_id: contactId, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })
  const threads = list.data?.pages.flatMap((page) => page.threads) ?? []
  const holdsLinkedMessage = (thread: Thread) => thread.messages.some((message) => message.id === linkedMessageId)

  // The linked mail may be in an older conversation than the first page holds: pages are read until it shows.
  const isLinkedMessageMissing = linkedMessageId !== null && !threads.some(holdsLinkedMessage)
  useEffect(() => {
    if (isLinkedMessageMissing && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage()
  }, [isLinkedMessageMissing, list.hasNextPage, list.isFetchingNextPage])

  // What a new email leaves from, and what tells "no email yet" from "no mailbox to read them from".
  const mailboxes = useQuery(actionQuery('mailbox.list', {}))
  const activeMailboxes = mailboxes.data?.mailboxes.filter((mailbox) => mailbox.status === 'active') ?? []
  const hasNoActiveMailbox = mailboxes.isSuccess && activeMailboxes.length === 0
  const [isWritingNewEmail, setIsWritingNewEmail] = useState(false)
  const [isSentEmailMissing, setIsSentEmailMissing] = useState(false)

  // No mail is kept for a member's own address, the first one anybody tries: the panel says so rather than stay empty.
  const contactEmails = list.data?.pages[0]?.contact_emails ?? []
  const teamEmails = contactEmails.filter((contactEmail) => contactEmail.history === 'team_address').map((contactEmail) => contactEmail.email)
  // A new email goes to an address whose mails are kept: sent to a teammate's, it would never show here.
  const recipientEmails = contactEmails.filter((contactEmail) => contactEmail.history !== 'team_address').map((contactEmail) => contactEmail.email)
  const hasOnlyTeamEmails = teamEmails.length > 0 && teamEmails.length === contactEmails.length
  const teamEmailsSentence = `${new Intl.ListFormat('en').format(teamEmails)} ${teamEmails.length === 1 ? "is a team member's address" : "are team members' addresses"}`

  return (
    <section aria-labelledby="contact-messages-title" className="flex flex-col gap-3 text-sm">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 id="contact-messages-title" className="font-medium">Emails</h2>
        {!isWritingNewEmail && recipientEmails.length > 0 && mailboxes.isSuccess && (hasNoActiveMailbox ? (
          // Without a mailbox to send from, the same button leads to where one is attached, in a new tab as below.
          <a href="/settings/connectors" target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })}>New email</a>
        ) : (
          <Button variant="outline" size="sm" onClick={() => { setIsWritingNewEmail(true); setIsSentEmailMissing(false) }}>New email</Button>
        ))}
      </div>

      {isWritingNewEmail && (
        <NewEmailForm
          contactId={contactId}
          recipientEmails={recipientEmails}
          mailboxes={activeMailboxes}
          onCancel={() => setIsWritingNewEmail(false)}
          onSent={(sent) => { setIsWritingNewEmail(false); setIsSentEmailMissing(sent.message === null) }}
        />
      )}
      {isSentEmailMissing && (
        <p role="status" className="text-xs text-muted-foreground">Email sent. It shows here once your mailbox has it.</p>
      )}

      {list.isPending && <p className="text-muted-foreground">Loading emails…</p>}
      {list.isError && (
        <div className="flex flex-col items-start gap-2">
          <p role="alert">{errorMessageOf(list.error)}</p>
          <Button variant="outline" size="sm" onClick={() => list.refetch()}>Try again</Button>
        </div>
      )}
      {list.isSuccess && threads.length === 0 && (
        <p className="text-muted-foreground">
          {hasOnlyTeamEmails ? (
            `${teamEmailsSentence}, and the CRM does not copy a teammate's mailbox. Add the address of someone outside the team to see their emails.`
          ) : hasNoActiveMailbox ? (
            <>
              No emails with this contact yet. Attach your mailbox on{' '}
              {/* A new tab: this panel also shows inside Gmail, where the link must not replace it. */}
              <a href="/settings/connectors" target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">Connectors</a>
              {' '}to see the ones you exchange.
            </>
          ) : contactEmails.some((contactEmail) => contactEmail.history === 'pending') ? (
            'No emails yet. Past emails with this contact arrive within five minutes.'
          ) : 'No emails found with this contact.'}
        </p>
      )}

      {threads.length > 0 && (
        <ol className="flex flex-col gap-2">
          {threads.map((thread, index) => (
            <ConversationThread
              key={thread.thread_key}
              thread={thread}
              linkedMessageId={linkedMessageId}
              isInitiallyOpen={linkedMessageId === null ? index === 0 : holdsLinkedMessage(thread)}
            />
          ))}
        </ol>
      )}
      {list.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {teamEmails.length > 0 && !hasOnlyTeamEmails && (
        <p className="text-xs text-muted-foreground">{teamEmailsSentence}: {teamEmails.length === 1 ? 'its' : 'their'} emails are not kept.</p>
      )}
    </section>
  )
}
