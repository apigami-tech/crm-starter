// The contract of the mailboxes: the ones each member attached in Mails et agenda, on the Connectors page.
import { z } from 'zod'
import { eventSchema } from './events'

export const MAILBOX_STATUSES = ['active', 'reconnect_required', 'revoked'] as const

export const mailboxSchema = z.object({
  connection_id: z.string(),
  email: z.string(),
  // Only an `active` mailbox receives new mails and sends a reply.
  status: z.enum(MAILBOX_STATUSES),
})
export type Mailbox = z.infer<typeof mailboxSchema>

// The mailboxes of the person calling, read again from Mails et agenda on each call and stored: the
// schedule then queues the history of a mailbox attached since the last one.
export const mailboxListInputSchema = z.object({})
export const mailboxListOutputSchema = z.object({ mailboxes: z.array(mailboxSchema) })

// Subscribed to connection.*: stores the connection of the event when it is newer than the one known.
export const receiveConnectionEventInputSchema = eventSchema
export const receiveConnectionEventOutputSchema = z.object({ outcome: z.enum(['saved', 'ignored']) })
