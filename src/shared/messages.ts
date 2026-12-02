// The contract of the exchanges: the mails the team exchanged with the addresses of its contacts, copied from
// the members' mailboxes by Mails et agenda and stored once for everyone.
import { z } from 'zod'
import { emailSchema } from './email'
import { eventSchema } from './events'

/** The plain text of a mail is cut there, and a reply is no longer. */
export const MESSAGE_TEXT_MAX_LENGTH = 50_000
/** How much of that text a mail carries in a list: message.get answers the whole of it. */
export const MESSAGE_EXCERPT_MAX_LENGTH = 500
/** A mail with more HTML than this is stored as its plain text alone. */
export const MESSAGE_HTML_MAX_LENGTH = 250_000
/** How many addresses one history task reads from one mailbox. */
export const HISTORY_ADDRESSES_PER_TASK = 10
export const MESSAGE_THREAD_PAGE_SIZE = 10

const messageIdSchema = z.number().int().positive()
const participantSchema = z.object({ email: z.string(), name: z.string().nullable() })

export const messageSchema = z.object({
  id: messageIdSchema,
  // The same for every mail of a conversation.
  thread_key: z.string(),
  subject: z.string(),
  from: participantSchema,
  to: z.array(participantSchema),
  cc: z.array(participantSchema),
  // ISO 8601 in UTC.
  sent_at: z.string(),
  // The first MESSAGE_EXCERPT_MAX_LENGTH characters of the mail as plain text.
  body_excerpt: z.string(),
  // Whether message.get has an HTML body to answer, which the page shows in place of the text.
  has_html: z.boolean(),
  // Whether the person calling holds this mail in a mailbox of theirs that is still active.
  can_reply: z.boolean(),
})
export type Message = z.infer<typeof messageSchema>

// The conversations with any address of the contact, the one with the latest mail first; inside a
// conversation, the mails from the oldest to the latest. The cursor walks towards older conversations.
export const contactListMessagesInputSchema = z.object({
  contact_id: z.number().int().positive(),
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(50).default(MESSAGE_THREAD_PAGE_SIZE),
})
export const contactListMessagesOutputSchema = z.object({
  threads: z.array(z.object({ thread_key: z.string(), messages: z.array(messageSchema) })),
  // Why a list may be empty, per address of the contact: `team_address` is a member's address or active mailbox, whose
  // mails are never kept; `pending` waits for the next run of internal.queue_history; `queued` had its history asked.
  contact_emails: z.array(z.object({ email: z.string(), history: z.enum(['team_address', 'pending', 'queued']) })),
  next_cursor: z.string().nullable(),
})

// The one action that answers a mail whole. A tool of the MCP server, whose answers stop at 64 KiB: the text
// fits, the HTML does not, so only the page asks for it, to show in a sandboxed frame, never in its own DOM.
export const messageGetInputSchema = z.object({ id: messageIdSchema, include_html: z.boolean().default(false) })
export const messageGetOutputSchema = z.object({
  message: messageSchema.extend({ body_text: z.string(), body_html: z.string().nullable() }),
})

// A plain-text reply in the conversation, sent from the caller's own copy of the mail. The page makes
// `idempotency_key` once when the reply is opened and sends it with each attempt; whether a second attempt
// leaves again is the mailbox's to say, so the page never sends again by itself.
export const messageReplyInputSchema = z.object({
  message_id: messageIdSchema,
  body: z.string().trim().min(1, 'Write a reply.').max(MESSAGE_TEXT_MAX_LENGTH, 'Keep the reply under 50,000 characters.'),
  idempotency_key: z.string().min(8).max(255),
})
// Null when the mail left but could not be read back: its event brings it.
export const messageReplyOutputSchema = z.object({ message: messageSchema.nullable() })

// A new plain-text mail to one address of a contact, outside any conversation, from an active mailbox of the
// caller (`connection_id`, as mailbox.list answers it). Same key and same answer as a reply.
export const messageSendInputSchema = z.object({
  contact_id: z.number().int().positive(),
  to: emailSchema,
  connection_id: z.string().min(1),
  subject: z.string().trim().min(1, 'Write a subject.').max(200, 'Keep the subject under 200 characters.'),
  body: z.string().trim().min(1, 'Write a message.').max(MESSAGE_TEXT_MAX_LENGTH, 'Keep the message under 50,000 characters.'),
  idempotency_key: z.string().min(8).max(255),
})
export const messageSendOutputSchema = messageReplyOutputSchema

// Subscribed to message.*: the event is only a notice, so nothing of its data is stored. It queues
// internal.sync_message for the person of the event, which reads the mail again.
export const receiveMessageEventInputSchema = eventSchema
export const receiveMessageEventOutputSchema = z.object({ outcome: z.enum(['queued', 'ignored']) })

// A task of the queue `incoming_messages`, run for the member whose mailbox holds the mail.
export const syncMessageInputSchema = z.object({ grant_id: z.string().min(1), message_id: z.string().min(1) })
export const syncMessageOutputSchema = z.object({ outcome: z.enum(['stored', 'ignored']) })

// Run by a cron every few minutes, the one place that queues history: a task per mailbox and per
// HISTORY_ADDRESSES_PER_TASK addresses, for each address and each mailbox whose history_queued_at is null.
export const queueHistoryInputSchema = z.object({})
export const queueHistoryOutputSchema = z.object({ queued_task_count: z.number().int() })

// A task of the queue `message_history`, run for the member of the mailbox: one page of the mails that
// mailbox exchanged with these addresses. `page_token` is where the previous page of the same task stopped.
export const syncHistoryInputSchema = z.object({
  grant_id: z.string().min(1),
  emails: z.array(emailSchema).min(1).max(HISTORY_ADDRESSES_PER_TASK),
  page_token: z.string().max(4000).optional(),
})
export const syncHistoryOutputSchema = z.object({ stored_count: z.number().int() })
