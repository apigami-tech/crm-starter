import { Autocomplete } from '@base-ui/react/autocomplete'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { actionQuery, errorMessageOf } from '@/client/api'
import { Button } from '@/client/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/client/components/ui/dialog'
import { formatInstant } from '@/client/lib/dates'
import type { ActionOutput } from '@/shared/actions'
import { SNIPPET_MATCH_END, SNIPPET_MATCH_START, searchQueryInputSchema } from '@/shared/search'

type FoundContact = ActionOutput<'search.query'>['contacts'][number]
type FoundMessage = ActionOutput<'search.query'>['messages'][number]
type FoundItem = FoundContact | FoundMessage
type FoundGroup = { value: string; items: FoundItem[] }

const ITEM_CLASS_NAME = 'grid cursor-default gap-0.5 rounded-sm px-2 py-1.5 text-sm outline-none data-highlighted:bg-muted'

// The snippet is plain text with each matched word between two marker characters: split on the opening
// marker, every piece but the first starts with a match. Never inserted as HTML.
const SnippetWithMatches = ({ snippet }: { snippet: string }) => (
  <>
    {snippet.split(SNIPPET_MATCH_START).map((piece, index) => {
      if (index === 0) return piece
      const [match, textAfterMatch] = piece.split(SNIPPET_MATCH_END)
      return <span key={index}><mark className="bg-transparent font-semibold text-foreground">{match}</mark>{textAfterMatch}</span>
    })}
  </>
)

/** The global search: its button in the header, and the palette that Ctrl+K or Cmd+K opens from anywhere. */
export const SearchPalette = () => {
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    const openOnShortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return
      // Ctrl+K belongs to the browser's address bar otherwise.
      event.preventDefault()
      setIsOpen(true)
    }
    window.addEventListener('keydown', openOnShortcut)
    return () => window.removeEventListener('keydown', openOnShortcut)
  }, [])

  // The server refuses a query the schema refuses, so nothing is asked before the query is long enough.
  const validQuery = searchQueryInputSchema.shape.query.safeParse(query)
  const search = useQuery({
    ...actionQuery('search.query', { query: validQuery.data ?? '' }),
    enabled: validQuery.success,
    // The results of the previous keystroke stay while the next ones load.
    placeholderData: keepPreviousData,
  })
  // One group per kind of thing found, and no group for a kind with nothing: the palette is empty with no group.
  const foundGroups: FoundGroup[] = [
    { value: 'Contacts', items: search.data?.contacts ?? [] },
    { value: 'Emails', items: search.data?.messages ?? [] },
  ].filter((group) => validQuery.success && group.items.length > 0)

  // `address` is the contact's sheet, with the mail to open it on when a mail was found.
  const openFoundItem = (address: string) => {
    setIsOpen(false)
    setQuery('')
    navigate(address)
  }

  return (
    <>
      <Button variant="outline" size="sm" className="ml-auto text-muted-foreground" onClick={() => setIsOpen(true)}>
        <SearchIcon /> Search
        <kbd className="ml-2 hidden font-sans text-xs sm:inline">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
      </Button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="top-24 translate-y-0 gap-0 overflow-hidden p-0" showCloseButton={false}>
          <DialogTitle className="sr-only">Search contacts and emails</DialogTitle>
          {/* filter={null}: the server has already matched, accents ignored. Base UI's own filter would hide
              "Hélène" from someone who typed "helene". */}
          <Autocomplete.Root
            open
            inline
            items={foundGroups}
            filter={null}
            autoHighlight="always"
            keepHighlight
            value={query}
            onValueChange={setQuery}
            itemToStringValue={(foundItem: FoundItem) => ('message_id' in foundItem ? foundItem.subject : foundItem.name)}
          >
            <div className="flex items-center gap-2 border-b px-3">
              <SearchIcon className="size-4 text-muted-foreground" aria-hidden />
              <Autocomplete.Input
                className="h-11 w-full bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
                placeholder="Search contacts and emails"
                aria-label="Search contacts and emails"
              />
            </div>
            {/* Empty stays in the page as a live region: the padding goes on what it holds. */}
            <Autocomplete.Empty>
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                {!validQuery.success ? 'Type at least 2 characters.'
                  : search.isError ? errorMessageOf(search.error)
                  : search.isPending ? 'Searching…'
                  : 'No contact or email matches.'}
              </p>
            </Autocomplete.Empty>
            <Autocomplete.List className="max-h-80 overflow-y-auto p-1 empty:hidden">
              {(foundGroup: FoundGroup) => (
                <Autocomplete.Group key={foundGroup.value} items={foundGroup.items}>
                  <Autocomplete.GroupLabel className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                    {foundGroup.value}
                  </Autocomplete.GroupLabel>
                  <Autocomplete.Collection>
                    {(foundItem: FoundItem) => 'message_id' in foundItem ? (
                      <Autocomplete.Item
                        key={`message-${foundItem.message_id}`}
                        value={foundItem}
                        // Enter on the highlighted item clicks it.
                        onClick={() => openFoundItem(`/contacts/${foundItem.contact_id}#message-${foundItem.message_id}`)}
                        className={ITEM_CLASS_NAME}
                      >
                        <span className="flex items-baseline gap-2">
                          <span className="truncate font-medium">{foundItem.subject || '(no subject)'}</span>
                          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                            {foundItem.contact_name}, {formatInstant(foundItem.sent_at)}
                          </span>
                        </span>
                        <span className="truncate text-xs text-muted-foreground"><SnippetWithMatches snippet={foundItem.snippet} /></span>
                      </Autocomplete.Item>
                    ) : (
                      <Autocomplete.Item
                        key={`contact-${foundItem.contact_id}`}
                        value={foundItem}
                        onClick={() => openFoundItem(`/contacts/${foundItem.contact_id}`)}
                        className={ITEM_CLASS_NAME}
                      >
                        <span className="flex items-baseline gap-2">
                          <span className="truncate font-medium">{foundItem.name}</span>
                          <span className="truncate text-xs text-muted-foreground">{foundItem.emails[0]}</span>
                        </span>
                        <span className="truncate text-xs text-muted-foreground"><SnippetWithMatches snippet={foundItem.snippet} /></span>
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.Collection>
                </Autocomplete.Group>
              )}
            </Autocomplete.List>
          </Autocomplete.Root>
        </DialogContent>
      </Dialog>
    </>
  )
}
