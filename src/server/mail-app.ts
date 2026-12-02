// Everything this app calls outside itself for the mails: Mails et agenda, the sub-app that reads and sends
// them, and Apigami's queues. A sub-app is called by a plain fetch at its address with no header of ours:
// Apigami carries the person the current request serves. Its contract is its manifest (catalog_read).
import type { Context } from 'hono'
import { z } from 'zod'
import { MAILBOX_STATUSES } from '@/shared/mailboxes'
import type { ActionName } from '@/shared/actions'
import type { AppEnvironment } from './environment'
import { ActionError } from './validation'

/** The application whose connection.* and message.* events this app handles: other connectors emit the same types. */
export const MAIL_APP_ID = '7224f3ef-e55e-45d4-a966-ce9503ad3c0b'
const MAIL_APP_ORIGIN = 'https://email-calendar.apigami.tech'

/** A connection as Mails et agenda answers and emits it, the fields this app reads. `account.id` is the address. */
export const mailConnectionSchema = z.object({
  id: z.string(),
  status: z.enum(MAILBOX_STATUSES),
  account: z.object({ id: z.string() }),
  updated_at: z.string(),
  extensions: z.object({ nylas: z.object({ grant_id: z.string() }) }),
})
export type MailConnection = z.infer<typeof mailConnectionSchema>

/** What a message.* event of Mails et agenda carries that this app reads: where to read the mail again. */
export const mailMessageReferenceSchema = z.object({ grant_id: z.string().min(1), id: z.string().min(1) })

const mailParticipantSchema = z.object({ email: z.string(), name: z.string().nullish() })

/** A mail as Mails et agenda answers it, the fields this app reads. `headers` only comes when asked for. */
const mailMessageSchema = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  from: z.array(mailParticipantSchema).default([]),
  to: z.array(mailParticipantSchema).default([]),
  cc: z.array(mailParticipantSchema).default([]),
  bcc: z.array(mailParticipantSchema).default([]),
  /** Unix seconds. */
  date: z.number(),
  snippet: z.string().nullish(),
  /** HTML, or plain text for a mail written without any. */
  body: z.string().nullish(),
  folders: z.array(z.string()).nullish(),
  headers: z.array(z.object({ name: z.string(), value: z.string() })).nullish(),
})
export type MailMessage = z.infer<typeof mailMessageSchema>

const DEFAULT_RETRY_AFTER_SECONDS = 60

const requestMailApp = async (path: string, init?: RequestInit) => {
  const response = await fetch(`${MAIL_APP_ORIGIN}${path}`, init)
  // A grant or a mail that is gone is an answer each caller reads; anything else is a failure to show or retry.
  if (!response.ok && response.status !== 404) {
    console.error('Mails et agenda refused', { path: path.split('?')[0], status: response.status })
    // 403: the person has not accepted the sub-app, or one of its permissions, on the Connectors page.
    if (response.status === 403) throw new ActionError(403, 'Mails et agenda is not open to you yet: attach a mailbox on the Connectors page.')
    // Busy or down: answered as 503 with Retry-After, a task waits instead of counting one of its few failures.
    if (response.status === 429 || response.status >= 500) {
      throw new ActionError(
        503, 'Mails et agenda cannot answer for now: try again in a moment.',
        Number(response.headers.get('Retry-After')) || DEFAULT_RETRY_AFTER_SECONDS,
      )
    }
    throw new ActionError(502, 'Mails et agenda refused the request.')
  }
  return response
}

const postJson = (body: unknown): RequestInit => (
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
)

/** The mailboxes of the person served, the revoked ones included. One page: nobody attaches fifty mailboxes. */
export const listMailConnections = async () => {
  const response = await requestMailApp('/connection/list', postJson({}))
  const { items } = z.object({ items: z.array(z.unknown()) }).parse(await response.json())
  // A connection still without a grant has nothing to read yet: it comes back by its event.
  return items.flatMap((item) => mailConnectionSchema.safeParse(item).data ?? [])
}

/** One mail with its headers, or null when the mailbox no longer holds it or is no longer the person's. */
export const getMailMessage = async (grantId: string, mailboxMessageId: string) => {
  const response = await requestMailApp(
    `/v3/grants/${encodeURIComponent(grantId)}/messages/${encodeURIComponent(mailboxMessageId)}?fields=include_headers`,
  )
  if (response.status === 404) return null
  return z.object({ data: mailMessageSchema }).parse(await response.json()).data
}

/**
 * One page of the mails a mailbox exchanged with `emails`, whole conversations, read from the sub-app's index.
 * `isIndexComplete` false: the mailbox is still being read there, and a later call will answer more.
 */
export const listMailMessages = async (grantId: string, emails: string[], pageToken: string | undefined) => {
  const query = new URLSearchParams({ any_email: emails.join(','), fields: 'include_headers' })
  if (pageToken !== undefined) query.set('page_token', pageToken)
  const response = await requestMailApp(`/v3/grants/${encodeURIComponent(grantId)}/messages?${query}`)
  if (response.status === 404) return { messages: [], nextPageToken: null, isIndexComplete: true }
  const page = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullish() }).parse(await response.json())
  return {
    // One mail of an unexpected shape must not stop the history of every other.
    messages: page.data.flatMap((message) => mailMessageSchema.safeParse(message).data ?? []),
    nextPageToken: page.next_cursor ?? null,
    isIndexComplete: response.headers.get('X-Email-Calendar-Index') !== 'incomplete',
  }
}

/**
 * Sends a plain-text mail for real, from a trial too: a reply in its conversation with `reply_to_message_id`,
 * a new mail without. Null when the mailbox is no longer the person's.
 * Only some mailboxes honour the Idempotency-Key header: never send again by code after a failure.
 */
export const sendMail = async (grantId: string, idempotencyKey: string, mail: {
  to: { email: string; name: string | null }[]
  subject: string
  body: string
  reply_to_message_id?: string
}) => {
  const request = postJson({ ...mail, is_plaintext: true })
  const response = await requestMailApp(
    `/v3/grants/${encodeURIComponent(grantId)}/messages/send`,
    { ...request, headers: { ...request.headers, 'Idempotency-Key': idempotencyKey } },
  )
  if (response.status === 404) return null
  return z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data
}

/** The action each queue of this app runs. A queue is not in the manifest: it is created on first use. */
const QUEUE_ACTIONS = {
  incoming_messages: 'internal.sync_message',
  message_history: 'internal.sync_history',
} satisfies Record<string, ActionName>

type Task = {
  /** Added again while it still waits, a task replaces itself: the same id never queues the work twice. */
  id: string
  /** The member the task runs for: its calls to the sub-app then read that person's mailboxes. */
  user_ref: string
  payload: Record<string, unknown>
}

/** Apigami takes 1,000 tasks a call. */
const MAX_TASKS_PER_CALL = 1000

/**
 * Queues tasks of one queue under the run token of the current request, which must serve nobody (a cron, an
 * event received): a person's run may only queue for that person.
 */
export const addTasks = async (c: Context<AppEnvironment>, queue: keyof typeof QUEUE_ACTIONS, tasks: Task[]) => {
  const appUrl = `${c.env.APIGAMI_API_URL}/v1/apps/${c.env.APIGAMI_APP_ID}`
  const headers = { Authorization: `Bearer ${c.req.header('X-Apigami-Run')}`, 'Content-Type': 'application/json' }
  const post = (batch: typeof tasks) => fetch(`${appUrl}/tasks`, {
    method: 'POST', headers, body: JSON.stringify({ tasks: batch.map((task) => ({ ...task, queue, action: QUEUE_ACTIONS[queue] })) }),
  })

  for (let start = 0; start < tasks.length; start += MAX_TASKS_PER_CALL) {
    const batch = tasks.slice(start, start + MAX_TASKS_PER_CALL)
    let response = await post(batch)
    if (response.status === 400 && (await response.clone().text()).includes('unknown queue')) {
      // The first task of an environment: the whole settings are required, none has a default.
      await fetch(`${appUrl}/queues/${queue}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          internal_app_path: `/api/${QUEUE_ACTIONS[queue].replaceAll('.', '/')}`,
          concurrency: 4,
          spacing_seconds: 0,
          timeout_seconds: 60,
          retry: { max_retries: 4, delay_seconds: 10, max_delay_seconds: 600 },
          hold_while_user_offline: null,
          hold_while_installs_offline: [],
        }),
      })
      response = await post(batch)
    }
    if (!response.ok) throw new Error(`Apigami answered ${response.status} to the tasks of ${queue}`)
  }
}
