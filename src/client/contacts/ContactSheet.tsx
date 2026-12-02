import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { actionQuery, errorMessageOf, httpStatusOf } from '@/client/api'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/client/components/ui/sheet'
import { formatInstant } from '@/client/lib/dates'
import { ContactMessages } from '@/client/messages/ContactMessages'
import { ContactForm } from './ContactForm'

const SheetMessage = ({ children }: { children: string }) => <p className="px-4 text-sm text-muted-foreground">{children}</p>

// The form is a component of its own, mounted here only once the contact is loaded, and keyed by the contact:
// without the key, what was typed on a contact would follow the person to the next one they open.
const LoadedContactForm = ({ contactId }: { contactId: number }) => {
  const contact = useQuery(actionQuery('contact.get', { id: contactId }))

  if (contact.isPending) return <SheetMessage>Loading…</SheetMessage>
  if (contact.isError) {
    return (
      <SheetMessage>
        {httpStatusOf(contact.error) === 404 ? 'This contact does not exist, or was deleted.' : errorMessageOf(contact.error)}
      </SheetMessage>
    )
  }
  return (
    <>
      <SheetDescription className="-mt-4 px-4 text-xs">
        Created {formatInstant(contact.data.contact.created_at)}, updated {formatInstant(contact.data.contact.updated_at)}
      </SheetDescription>
      {/* The form scrolls alone when it is the whole sheet; here it takes its height and the two scroll together. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>form]:flex-none">
        <ContactForm key={contactId} contact={contact.data.contact} />
        <div className="px-4 pt-4 pb-6">
          <ContactMessages key={contactId} contactId={contactId} />
        </div>
      </div>
    </>
  )
}

/** The sheet over the list: the contact of /contacts/:id, or the creation of one at /contacts/new. */
export const ContactSheet = () => {
  const { id } = useParams()
  const navigate = useNavigate()
  // The filters and the sort of the list stay in the address while the sheet opens and closes.
  const { search, hash } = useLocation()

  return (
    <Sheet open onOpenChange={(isOpen) => { if (!isOpen) navigate({ pathname: '/', search }) }}>
      {/* Opened on a mail, the sheet leaves the focus where it is: focusing the name scrolls back above the mail. */}
      <SheetContent
        initialFocus={hash.startsWith('#message-') ? false : undefined}
        className="gap-4 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader>
          <SheetTitle>{id === 'new' ? 'New contact' : 'Contact'}</SheetTitle>
        </SheetHeader>
        {id === 'new' ? (
          <ContactForm
            contact={null}
            onCreated={({ contact, outcome }) => {
              if (outcome === 'found') toast(`One of these addresses already belongs to ${contact.name}.`)
              if (outcome === 'restored') toast(`${contact.name} had been deleted and is restored.`)
              navigate({ pathname: `/contacts/${contact.id}`, search }, { replace: true })
            }}
          />
        ) : (
          <LoadedContactForm contactId={Number(id)} />
        )}
      </SheetContent>
    </Sheet>
  )
}
