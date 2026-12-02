import { Hono, type Context } from 'hono'
import type { ActionOutput } from '@/shared/actions'
import { emailSchema } from '@/shared/email'
import { GMAIL_DOMAIN } from '@/shared/gmail'
import type { AppEnvironment } from './environment'
import { decodeHtmlEntities } from './messages'
import { ActionError, inputOf } from './validation'

// The side panel on Gmail: who the conversation open in the tab is with. Gmail writes each participant as
// <span email="…" name="…">, in a mail of an open conversation (a list item) and in a row of the list of mails
// alike: only the first is read.
export const gmailRoutes = new Hono<AppEnvironment>()

// `title` always matches: a selector that matches nothing is a 502 whose reason never reaches this code, which
// could then not tell the list of mails from a tab it cannot read.
const CORRESPONDENT_SELECTOR = 'title, div[role="main"] [role="listitem"] span[email]'

const attributeOf = (tag: string, name: string) => {
  const value = tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
  return value === undefined ? null : decodeHtmlEntities(value).trim()
}

/** The participants in the HTML read from the tab, each address once. Only whole tags count: the end may be cut. */
export const correspondentsOf = (html: string) => {
  const nameByEmail = new Map<string, string | null>()
  for (const [tag] of html.matchAll(/<span\b[^>]*>/g)) {
    const email = emailSchema.safeParse(attributeOf(tag, 'email'))
    // Gmail repeats the address as the name when it knows none.
    const name = attributeOf(tag, 'name')
    if (email.success && !nameByEmail.get(email.data)) nameByEmail.set(email.data, name && name.toLowerCase() !== email.data ? name : null)
  }
  return [...nameByEmail].map(([email, name]) => ({ email, name }))
}

// A browser operation on Gmail, under the token of this request: run in a browser of its person.
const callGmailTab = (c: Context<AppEnvironment>, op: string, params: Record<string, unknown>) => (
  fetch(`${c.env.APIGAMI_API_URL}/call`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.req.header('X-Apigami-Run')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, params: { domain: GMAIL_DOMAIN, ...params } }),
  })
)

// Without a tab id, tabs.read would take the first Gmail tab, which need not be the panel's: the tab is the
// one at the panel's address, the one in front when several are.
const findTabIdByUrl = async (c: Context<AppEnvironment>, url: string) => {
  const response = await callGmailTab(c, 'tabs.list', {})
  const answer: { result?: { tabs?: { id: number; url: string; active: boolean }[] } } = await response.json()
  const tabs = answer.result?.tabs?.filter((tab) => tab.url === url) ?? []
  return (tabs.find((tab) => tab.active) ?? tabs[0])?.id
}

gmailRoutes.post('/api/gmail/list_correspondents', async (c) => {
  const input = await inputOf(c, 'gmail.list_correspondents')
  const response = await callGmailTab(c, 'tabs.read', {
    tabId: input.tab_id ?? await findTabIdByUrl(c, input.url), selector: CORRESPONDENT_SELECTOR, format: 'html', maxChars: 50_000,
  })
  if (!response.ok) {
    // Not JSON on every failure: a 502 comes back as the plain text "error code: 502".
    console.error('tabs.read refused', { status: response.status, body: (await response.text()).slice(0, 200) })
    throw new ActionError(502, 'The Gmail tab could not be read: reload it, then open the conversation again.')
  }
  const answer: { result?: { content?: string } } = await response.json()

  const { results: ownAddresses } = await c.env.DB.prepare('select email from member_mailboxes where person_id = ?1')
    .bind(c.var.person.id).all<{ email: string }>()
  const ownEmails = new Set([c.var.person.email, ...ownAddresses.map((mailbox) => mailbox.email)])
  const correspondents = correspondentsOf(answer.result?.content ?? '').filter((correspondent) => !ownEmails.has(correspondent.email))

  const { results: contacts } = await c.env.DB.prepare(
    `select contact_emails.email, contacts.id, contacts.name
     from contact_emails join contacts on contacts.id = contact_emails.contact_id
     where contact_emails.email in (select value from json_each(?1)) and contacts.deleted_at is null`,
  ).bind(JSON.stringify(correspondents.map((correspondent) => correspondent.email))).all<{ email: string; id: number; name: string }>()

  return c.json({
    correspondents: correspondents.map((correspondent) => {
      const contact = contacts.find((candidate) => candidate.email === correspondent.email)
      return { ...correspondent, contact: contact ? { id: contact.id, name: contact.name } : null }
    }),
  } satisfies ActionOutput<'gmail.list_correspondents'>)
})
