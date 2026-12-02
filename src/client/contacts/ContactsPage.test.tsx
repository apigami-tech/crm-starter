// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Toaster } from '@/client/components/ui/sonner'
import { queryClient } from '@/client/query-client'
import type { Contact } from '@/shared/contacts'
import { ContactsPage } from './ContactsPage'

// A server with three contacts that answers two per page, so that one of them is beyond the page shown.
const contactNamed = (id: number, name: string): Contact => ({
  id,
  name,
  emails: [],
  phone: null,
  notes: null,
  status: 'new',
  owner_person_id: null,
  owner_name: null,
  follow_up_on: null,
  created_at: '2026-11-02T09:00:00.000Z',
  updated_at: '2026-11-02T09:00:00.000Z',
})
const everyContact = [contactNamed(1, 'Ada'), contactNamed(2, 'Grace'), contactNamed(3, 'Hedy')]
let deletedIds: number[]
let calls: { action: string; input: unknown }[]

beforeEach(() => {
  deletedIds = []
  calls = []
  vi.stubGlobal('apigami', {
    ready: async () => {},
    call: async (action: string, input: { ids: number[]; cursor?: string }) => {
      calls.push({ action, input })
      const contacts = everyContact.filter((contact) => !deletedIds.includes(contact.id))
      if (action === 'person.list') return { people: [] }
      if (action === 'contact.list') {
        return input.cursor
          ? { contacts: contacts.slice(2), next_cursor: null, total: contacts.length }
          : { contacts: contacts.slice(0, 2), next_cursor: contacts.length > 2 ? 'after-2' : null, total: contacts.length }
      }
      if (action === 'contact.list_ids') return { ids: contacts.map((contact) => contact.id) }
      if (action === 'contact.delete') {
        deletedIds = input.ids
        return { deleted_ids: input.ids }
      }
      if (action === 'contact.restore') {
        deletedIds = []
        return { restored_ids: input.ids }
      }
      throw new Error(`unexpected action ${action}`)
    },
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
})

// jsdom has no pointer capture, which a toast asks for when it is clicked.
Element.prototype.setPointerCapture = () => {}

const user = userEvent.setup()

const openContactsPage = async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ContactsPage />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByText('Ada')
}

const inputsOf = (action: string) => calls.filter((call) => call.action === action).map((call) => call.input)

it('selects one contact, the contacts shown, then every contact the filters match', async () => {
  await openContactsPage()

  await user.click(screen.getByRole('checkbox', { name: 'Select Ada' }))
  expect(screen.getByText('1 selected')).toBeTruthy()

  await user.click(screen.getByRole('checkbox', { name: 'Select the contacts shown' }))
  expect(screen.getByText('2 selected')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Select all 3' }))
  expect(await screen.findByText('3 selected')).toBeTruthy()
})

it('deletes the selection, then restores the same contacts from the toast', async () => {
  await openContactsPage()
  await user.click(screen.getByRole('checkbox', { name: 'Select Ada' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Grace' }))
  await user.click(screen.getByRole('button', { name: 'Delete' }))

  // The list is read again after the deletion: the third contact is the only one left, and nothing is selected.
  await waitFor(() => expect(screen.queryByText('Ada')).toBeNull())
  expect(inputsOf('contact.delete')).toEqual([{ ids: [1, 2] }])
  expect(screen.queryByText(/selected/)).toBeNull()

  await user.click(await screen.findByRole('button', { name: 'Undo' }))
  await screen.findByText('Ada')
  expect(inputsOf('contact.restore')).toEqual([{ ids: [1, 2] }])
})

it('loads the next page after the cursor the server answered', async () => {
  await openContactsPage()
  expect(screen.queryByText('Hedy')).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Load more' }))
  await screen.findByText('Hedy')
  expect(inputsOf('contact.list').at(-1)).toMatchObject({ cursor: 'after-2' })
})
