import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownIcon, ArrowUpIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, Outlet, useLocation, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { z } from 'zod'
import { actionQuery, api, errorMessageOf } from '@/client/api'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Checkbox } from '@/client/components/ui/checkbox'
import { Input } from '@/client/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/client/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/client/components/ui/table'
import { formatDateOnly, formatInstant } from '@/client/lib/dates'
import {
  CONTACT_SORT_KEYS,
  CONTACT_STATUSES,
  CONTACT_STATUS_LABELS,
  MAX_CONTACT_IDS_PER_CALL,
  contactListInputSchema,
} from '@/shared/contacts'

// What the address of the list holds: the filters and the sort. The cursor and the page size never go there.
const listAddressSchema = contactListInputSchema.omit({ cursor: true, limit: true })
type ListAddress = z.output<typeof listAddressSchema>

const statusItems = [
  { value: null, label: 'Any status' },
  ...CONTACT_STATUSES.map((status) => ({ value: status, label: CONTACT_STATUS_LABELS[status] })),
]

const SORT_LABELS: Record<(typeof CONTACT_SORT_KEYS)[number], string> = {
  name: 'Name',
  follow_up_on: 'Follow up on',
  created_at: 'Created',
}

// contact.delete and contact.restore take MAX_CONTACT_IDS_PER_CALL ids: a larger selection goes in several
// calls, one after the other. Answers the ids the server changed.
const changeInChunks = async (ids: number[], changeChunk: (chunkIds: number[]) => Promise<number[]>) => {
  const changedIds: number[] = []
  for (let start = 0; start < ids.length; start += MAX_CONTACT_IDS_PER_CALL) {
    changedIds.push(...await changeChunk(ids.slice(start, start + MAX_CONTACT_IDS_PER_CALL)))
  }
  return changedIds
}

const countOfContacts = (count: number) => `${count} ${count === 1 ? 'contact' : 'contacts'}`

/** The list at /. Its filters and sort are read from the address, so a reload or a shared link shows the same list. */
export const ContactsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams()
  const { search } = useLocation()
  const people = useQuery(actionQuery('person.list', {}))

  // The address holds text only: the one numeric filter is converted before the schema reads it. An address
  // the schema refuses, edited by hand, shows the unfiltered list.
  const address = Object.fromEntries(searchParams)
  const parsedAddress = listAddressSchema.safeParse({
    ...address,
    owner_person_id: address.owner_person_id ? Number(address.owner_person_id) : undefined,
  })
  const listAddress = parsedAddress.success ? parsedAddress.data : listAddressSchema.parse({})
  const { sort_by, sort_direction, ...filters } = listAddress

  // Every change goes in one setSearchParams: two calls in the same turn do not compose, the second wins.
  const changeListAddress = (changes: { [Name in keyof ListAddress]?: ListAddress[Name] | null }) => {
    setSearchParams((previousSearchParams) => {
      const nextSearchParams = new URLSearchParams(previousSearchParams)
      for (const [name, value] of Object.entries(changes)) {
        if (value === null || value === undefined || value === '') nextSearchParams.delete(name)
        else nextSearchParams.set(name, String(value))
      }
      return nextSearchParams
    }, { replace: true })
  }

  const ownerItems = [
    { value: null, label: 'Any owner' },
    ...(people.data?.people ?? []).map((person) => ({ value: person.id, label: person.name ?? person.email })),
  ]

  return (
    <div className="mx-auto grid max-w-6xl gap-4">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">Contacts</h1>
        <Link to={{ pathname: '/contacts/new', search }} className={buttonVariants({ size: 'sm' })}>
          <PlusIcon /> New contact
        </Link>
      </div>

      <div className="flex flex-wrap gap-2">
        <form
          role="search"
          className="min-w-48 flex-1 sm:max-w-xs"
          onSubmit={(event) => {
            event.preventDefault()
            changeListAddress({ query: String(new FormData(event.currentTarget).get('query')).trim() })
          }}
        >
          {/* Keyed by the query of the address, so that a query cleared elsewhere empties the input. */}
          <Input
            key={filters.query}
            name="query"
            type="search"
            defaultValue={filters.query}
            placeholder="Filter by name, email or notes"
            aria-label="Filter contacts"
            enterKeyHint="search"
          />
        </form>
        <Select items={statusItems} value={filters.status ?? null} onValueChange={(status) => changeListAddress({ status })}>
          <SelectTrigger aria-label="Status" className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            {statusItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select
          items={ownerItems}
          value={filters.owner_person_id ?? null}
          onValueChange={(ownerPersonId) => changeListAddress({ owner_person_id: ownerPersonId })}
        >
          <SelectTrigger aria-label="Owner" className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            {ownerItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* Keyed by the filters: the selection and the pages loaded belong to one filtered list, and start
          again when the filters change. */}
      <ContactList
        key={JSON.stringify(filters)}
        listAddress={listAddress}
        ownerNameOfPersonId={new Map(people.data?.people.map((person) => [person.id, person.name ?? person.email]))}
        onSort={(sortKey) => changeListAddress({
          sort_by: sortKey,
          sort_direction: sort_by === sortKey && sort_direction === 'asc' ? 'desc' : 'asc',
        })}
        onClearFilters={() => changeListAddress({ query: null, status: null, owner_person_id: null })}
      />

      {/* The sheet of the contact opened at /contacts/:id, over the list. */}
      <Outlet />
    </div>
  )
}

const ContactList = (props: {
  listAddress: ListAddress
  ownerNameOfPersonId: Map<number, string>
  onSort: (sortKey: ListAddress['sort_by']) => void
  onClearFilters: () => void
}) => {
  const { sort_by, sort_direction, ...filters } = props.listAddress
  const hasFilters = Object.values(filters).some((filter) => filter !== undefined)
  const { search } = useLocation()
  const queryClient = useQueryClient()

  // The server sorts, filters and cuts the pages: nothing is sorted or filtered here. Each page asks for the
  // one after the cursor the previous page answered.
  const list = useInfiniteQuery({
    queryKey: ['contact.list', props.listAddress],
    queryFn: ({ pageParam }) => api('contact.list', { ...props.listAddress, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    // A change of sort keeps the rows on screen until the sorted ones arrive.
    placeholderData: keepPreviousData,
  })
  const contacts = list.data?.pages.flatMap((page) => page.contacts) ?? []
  const total = list.data?.pages[0]?.total ?? 0

  // The selection is a set of ids, not "every row but these": a bulk action touches what the person saw selected.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(new Set())
  const areAllLoadedContactsSelected = contacts.length > 0 && contacts.every((contact) => selectedIds.has(contact.id))
  const setAreSelected = (ids: number[], areSelected: boolean) => {
    const nextSelectedIds = new Set(selectedIds)
    for (const id of ids) {
      if (areSelected) nextSelectedIds.add(id)
      else nextSelectedIds.delete(id)
    }
    setSelectedIds(nextSelectedIds)
  }

  const restoreContacts = useMutation({
    mutationFn: (ids: number[]) => changeInChunks(ids, async (chunkIds) => (await api('contact.restore', { ids: chunkIds })).restored_ids),
    onSuccess: (restoredIds) => toast(`${countOfContacts(restoredIds.length)} restored`),
    onError: (error) => toast.error(errorMessageOf(error)),
  })
  const deleteContacts = useMutation({
    mutationFn: (ids: number[]) => changeInChunks(ids, async (chunkIds) => (await api('contact.delete', { ids: chunkIds })).deleted_ids),
    onSuccess: (deletedIds) => {
      setSelectedIds(new Set())
      toast(`${countOfContacts(deletedIds.length)} deleted`, {
        duration: 10_000,
        action: { label: 'Undo', onClick: () => restoreContacts.mutate(deletedIds) },
      })
    },
    onError: (error) => toast.error(errorMessageOf(error)),
  })
  // "Select all" reaches beyond the pages loaded: the server answers every id the same filters match.
  const selectAllMatchingContacts = () => queryClient.fetchQuery(actionQuery('contact.list_ids', filters)).then(
    ({ ids }) => setSelectedIds(new Set(ids)),
    (error) => toast.error(errorMessageOf(error)),
  )

  if (list.isPending) return <p className="py-10 text-center text-sm text-muted-foreground">Loading contacts…</p>
  if (list.isError) {
    return (
      <div className="grid justify-items-center gap-3 py-10 text-sm">
        <p role="alert">{errorMessageOf(list.error)}</p>
        <Button variant="outline" size="sm" onClick={() => list.refetch()}>Try again</Button>
      </div>
    )
  }
  if (contacts.length === 0) {
    return (
      <div className="grid justify-items-center gap-3 py-10 text-sm">
        <p className="text-muted-foreground">{hasFilters ? 'No contact matches these filters.' : 'No contacts yet.'}</p>
        {hasFilters
          ? <Button variant="outline" size="sm" onClick={props.onClearFilters}>Clear filters</Button>
          : <Link to="/contacts/new" className={buttonVariants({ variant: 'outline', size: 'sm' })}>New contact</Link>}
      </div>
    )
  }

  const sortableHead = (sortKey: ListAddress['sort_by'], className?: string) => (
    <TableHead
      className={className}
      aria-sort={sort_by !== sortKey ? undefined : sort_direction === 'asc' ? 'ascending' : 'descending'}
    >
      <button type="button" className="-mx-1 inline-flex items-center gap-1 rounded-sm px-1 py-0.5" onClick={() => props.onSort(sortKey)}>
        {SORT_LABELS[sortKey]}
        {sort_by === sortKey && (sort_direction === 'asc' ? <ArrowUpIcon className="size-3.5" /> : <ArrowDownIcon className="size-3.5" />)}
      </button>
    </TableHead>
  )

  return (
    <div className="grid gap-3">
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted px-3 py-2 text-sm">
          <span className="font-medium" aria-live="polite">{selectedIds.size} selected</span>
          {selectedIds.size < total && (
            <Button variant="link" size="sm" className="px-0" onClick={selectAllMatchingContacts}>Select all {total}</Button>
          )}
          <Button variant="link" size="sm" className="px-0" onClick={() => setSelectedIds(new Set())}>Clear</Button>
          <Button
            variant="destructive"
            size="sm"
            className="ml-auto"
            disabled={deleteContacts.isPending}
            onClick={() => deleteContacts.mutate([...selectedIds])}
          >
            Delete
          </Button>
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-8">
              <Checkbox
                aria-label="Select the contacts shown"
                checked={areAllLoadedContactsSelected}
                indeterminate={!areAllLoadedContactsSelected && contacts.some((contact) => selectedIds.has(contact.id))}
                onCheckedChange={(isChecked) => setAreSelected(contacts.map((contact) => contact.id), isChecked)}
              />
            </TableHead>
            {sortableHead('name')}
            <TableHead className="hidden md:table-cell">Email</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden lg:table-cell">Owner</TableHead>
            {sortableHead('follow_up_on', 'hidden sm:table-cell')}
            {sortableHead('created_at', 'hidden lg:table-cell')}
          </TableRow>
        </TableHeader>
        <TableBody>
          {contacts.map((contact) => (
            <TableRow key={contact.id} data-state={selectedIds.has(contact.id) ? 'selected' : undefined}>
              <TableCell>
                <Checkbox
                  aria-label={`Select ${contact.name}`}
                  checked={selectedIds.has(contact.id)}
                  onCheckedChange={(isChecked) => setAreSelected([contact.id], isChecked)}
                />
              </TableCell>
              <TableCell className="max-w-56 truncate font-medium">
                <Link to={{ pathname: `/contacts/${contact.id}`, search }} className="rounded-sm underline-offset-4 hover:underline">
                  {contact.name}
                </Link>
              </TableCell>
              <TableCell className="hidden max-w-64 truncate text-muted-foreground md:table-cell">
                {contact.emails[0]}
                {contact.emails.length > 1 && ` +${contact.emails.length - 1}`}
              </TableCell>
              <TableCell>{CONTACT_STATUS_LABELS[contact.status]}</TableCell>
              <TableCell className="hidden lg:table-cell">
                {contact.owner_person_id !== null && props.ownerNameOfPersonId.get(contact.owner_person_id)}
              </TableCell>
              <TableCell className="hidden tabular-nums sm:table-cell">
                {contact.follow_up_on && formatDateOnly(contact.follow_up_on)}
              </TableCell>
              <TableCell className="hidden text-muted-foreground tabular-nums lg:table-cell">{formatInstant(contact.created_at)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>{contacts.length} of {countOfContacts(total)}</span>
        {list.hasNextPage && (
          <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
            {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        )}
      </div>
    </div>
  )
}
