import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { actionQuery, api, errorMessageOf } from '@/client/api'
import { Button } from '@/client/components/ui/button'
import { formatDateOnly } from '@/client/lib/dates'
import { ContactMessages } from '@/client/messages/ContactMessages'
import type { ActionOutput } from '@/shared/actions'
import { CONTACT_STATUS_LABELS } from '@/shared/contacts'

type Correspondent = ActionOutput<'gmail.list_correspondents'>['correspondents'][number]

// Gmail draws a conversation a moment after its address changes: an empty answer is asked again every 2 s,
// this many times, then the person asks with "Refresh".
const MAX_EMPTY_READS = 5

const KnownContact = ({ contactId }: { contactId: number }) => {
  const contact = useQuery(actionQuery('contact.get', { id: contactId }))

  if (contact.isPending) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (contact.isError) return <p role="alert" className="text-sm">{errorMessageOf(contact.error)}</p>
  const { name, emails, phone, status, follow_up_on: followUpOn, notes } = contact.data.contact
  return (
    <>
      <div className="flex flex-col gap-1 text-sm">
        <div className="flex items-baseline gap-2">
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{name}</h1>
          <a
            href={`/contacts/${contactId}`}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Open in CRM
          </a>
        </div>
        <p className="text-muted-foreground">
          {CONTACT_STATUS_LABELS[status]}{followUpOn && `, follow up on ${formatDateOnly(followUpOn)}`}
        </p>
        <p className="wrap-anywhere text-muted-foreground">{[...emails, phone].filter(Boolean).join(' · ')}</p>
        {notes && <p className="line-clamp-3 whitespace-pre-wrap">{notes}</p>}
      </div>
      <ContactMessages contactId={contactId} />
    </>
  )
}

const UnknownCorrespondent = ({ correspondent }: { correspondent: Correspondent }) => {
  // The list of correspondents is read again after the write, like everything else: the contact then shows.
  const createContact = useMutation({
    mutationFn: () => api('contact.create', { name: correspondent.name ?? correspondent.email, emails: [correspondent.email] }),
  })
  return (
    <div className="flex flex-col items-start gap-1 text-sm">
      <h1 className="text-base font-semibold">{correspondent.name ?? correspondent.email}</h1>
      {correspondent.name && <p className="wrap-anywhere text-muted-foreground">{correspondent.email}</p>}
      <p className="text-muted-foreground">Not in your contacts.</p>
      <Button size="sm" className="mt-2" disabled={createContact.isPending} onClick={() => createContact.mutate()}>
        Create contact
      </Button>
      {createContact.isError && <p role="alert" className="text-destructive">{errorMessageOf(createContact.error)}</p>}
    </div>
  )
}

/** The side panel on Gmail: who the conversation open in the tab is with, their contact or the button to create it. */
export const GmailPanel = () => {
  // App renders this after me.get answered, so after apigami.ready(): the state is already the tab's.
  const [tab, setTab] = useState(apigami.state)
  useEffect(() => apigami.onChange(setTab), [])
  // Full page, the panel is beside no tab and its state has no address.
  const tabUrl = tab?.url || null
  const [selectedEmail, setSelectedEmail] = useState<string | null>(null)

  // The address of the tab is part of the key: the answer for the conversation left is never shown for the next.
  const correspondentList = useQuery({
    ...actionQuery('gmail.list_correspondents', { tab_id: tab?.tab_id ?? null, url: tabUrl ?? '' }),
    enabled: tabUrl !== null,
    refetchInterval: ({ state }) =>
      state.data?.correspondents.length === 0 && state.dataUpdateCount < MAX_EMPTY_READS ? 2000 : false,
  })
  const correspondents = correspondentList.data?.correspondents ?? []
  // A choice made on a previous conversation matches nobody here, and falls back to the first contact known.
  const shownCorrespondent = correspondents.find((correspondent) => correspondent.email === selectedEmail)
    ?? correspondents.find((correspondent) => correspondent.contact !== null)
    ?? correspondents[0]

  return (
    <main className="flex min-h-svh flex-col gap-4 p-3">
      {tabUrl === null ? (
        <p className="text-sm text-muted-foreground">This panel shows beside a conversation in Gmail.</p>
      ) : correspondentList.isPending ? (
        <p className="text-sm text-muted-foreground">Reading the conversation…</p>
      ) : correspondentList.isError ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p role="alert">{errorMessageOf(correspondentList.error)}</p>
          <Button variant="outline" size="sm" onClick={() => correspondentList.refetch()}>Try again</Button>
        </div>
      ) : !shownCorrespondent ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-muted-foreground">Open a conversation to see who it is with.</p>
          <Button variant="outline" size="sm" disabled={correspondentList.isFetching} onClick={() => correspondentList.refetch()}>
            Refresh
          </Button>
        </div>
      ) : (
        <>
          {correspondents.length > 1 && (
            <nav aria-label="People in this conversation" className="flex flex-wrap gap-1">
              {correspondents.map((correspondent) => (
                <Button
                  key={correspondent.email}
                  variant={correspondent === shownCorrespondent ? 'secondary' : 'ghost'}
                  size="xs"
                  aria-pressed={correspondent === shownCorrespondent}
                  onClick={() => setSelectedEmail(correspondent.email)}
                >
                  {correspondent.contact?.name ?? correspondent.name ?? correspondent.email}
                </Button>
              ))}
            </nav>
          )}
          {shownCorrespondent.contact
            // Keyed by the contact, so that a reply being written does not follow to the next person.
            ? <KnownContact key={shownCorrespondent.contact.id} contactId={shownCorrespondent.contact.id} />
            : <UnknownCorrespondent key={shownCorrespondent.email} correspondent={shownCorrespondent} />}
        </>
      )}
    </main>
  )
}
