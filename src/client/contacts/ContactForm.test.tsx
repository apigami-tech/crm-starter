// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { actionQuery } from '@/client/api'
import { queryClient } from '@/client/query-client'
import type { Contact } from '@/shared/contacts'
import { ContactSheet } from './ContactSheet'

// The form is tested where it lives, in the sheet of /contacts/:id, against a server that keeps one contact.
let contactOnServer: Contact
let updateInputs: unknown[]
let refuseNextUpdateWith: { status: number; body: { error: string; message: string } } | null
let answerUpdates: Promise<void>

beforeEach(() => {
  contactOnServer = {
    id: 7,
    name: 'Ada Lovelace',
    emails: ['ada@contoso.com'],
    phone: null,
    notes: null,
    status: 'new',
    owner_person_id: null,
    owner_name: null,
    follow_up_on: null,
    created_at: '2026-11-02T09:00:00.000Z',
    updated_at: '2026-11-02T09:00:00.000Z',
  }
  updateInputs = []
  refuseNextUpdateWith = null
  answerUpdates = Promise.resolve()
  vi.stubGlobal('apigami', {
    ready: async () => {},
    call: async (action: string, input: Partial<Contact>) => {
      if (action === 'person.list') return { people: [{ id: 1, email: 'grace@contoso.com', name: 'Grace', has_joined: true }] }
      if (action === 'contact.get') return { contact: contactOnServer }
      if (action === 'contact.list_messages') return { threads: [], contact_emails: [], next_cursor: null }
      if (action === 'mailbox.list') return { mailboxes: [] }
      if (action !== 'contact.update') throw new Error(`unexpected action ${action}`)
      updateInputs.push(input)
      await answerUpdates
      if (refuseNextUpdateWith) {
        const refusal = refuseNextUpdateWith
        refuseNextUpdateWith = null
        throw Object.assign(new Error('refused'), refusal)
      }
      const savedContact = { ...contactOnServer, ...input }
      // A save may land after the sheet moved on to another contact, which it must not change.
      if (input.id === contactOnServer.id) contactOnServer = savedContact
      return { contact: savedContact }
    },
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
})

const user = userEvent.setup()

const openContactSheet = async (address = '/contacts/7') => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[address]}>
        <Link to="/contacts/8">Open contact 8</Link>
        <Routes>
          <Route path="/contacts/:id" element={<ContactSheet />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByLabelText('Name')
}

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const saveStatus = () => screen.getByRole('status').textContent

it('takes the focus to the name when it opens, unless it opens on a mail, which the focus would scroll away from', async () => {
  // A contact already loaded, as when the search palette opens the sheet of a contact seen before.
  queryClient.setQueryData(actionQuery('contact.get', { id: 7 }).queryKey, { contact: contactOnServer })
  await openContactSheet()
  await waitFor(() => expect(document.activeElement).toBe(field('Name')))
  cleanup()

  await openContactSheet('/contacts/7#message-3')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(document.activeElement).not.toBe(field('Name'))
})

it('saves a text field alone when the person leaves it, and says so', async () => {
  await openContactSheet()
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  await user.type(field('Phone'), '0102030405')
  expect(updateInputs).toEqual([])
  await user.tab()

  await waitFor(() => expect(saveStatus()).toBe('Saved'))
  expect(updateInputs).toEqual([{ id: 7, phone: '0102030405' }])
})

it('saves a list, a date and the removal of an address as soon as they change, with no blur', async () => {
  await openContactSheet()
  await user.click(screen.getByRole('combobox', { name: 'Status' }))
  await user.click(await screen.findByRole('option', { name: 'Customer' }))
  await waitFor(() => expect(updateInputs).toEqual([{ id: 7, status: 'customer' }]))

  fireEvent.change(field('Follow up on'), { target: { value: '2026-12-01' } })
  await waitFor(() => expect(updateInputs[1]).toEqual({ id: 7, follow_up_on: '2026-12-01' }))

  fireEvent.click(screen.getByRole('button', { name: 'Remove email address 1' }))
  await waitFor(() => expect(updateInputs[2]).toEqual({ id: 7, emails: [] }))
})

it('no longer holds a field as changed once it is saved', async () => {
  await openContactSheet()
  await user.type(field('Phone'), '0102030405')
  await user.tab()
  await waitFor(() => expect(saveStatus()).toBe('Saved'))

  await user.type(field('Notes'), 'Met in London')
  await user.tab()
  await waitFor(() => expect(updateInputs).toHaveLength(2))
  expect(updateInputs[1]).toEqual({ id: 7, notes: 'Met in London' })

  // A saved field follows the server again, and the value it was saved with can be typed and saved once more.
  contactOnServer = { ...contactOnServer, notes: 'Met in Paris' }
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(field('Notes').value).toBe('Met in Paris'))
  fireEvent.change(field('Notes'), { target: { value: 'Met in London' } })
  fireEvent.blur(field('Notes'))
  await waitFor(() => expect(updateInputs).toHaveLength(3))
})

it('keeps what is being typed when the contact is read again', async () => {
  await openContactSheet()
  await user.clear(field('Name'))
  await user.type(field('Name'), 'Ada King')

  contactOnServer = { ...contactOnServer, name: 'Augusta Ada', phone: '0600000000' }
  await act(() => queryClient.invalidateQueries())

  await waitFor(() => expect(field('Phone').value).toBe('0600000000'))
  expect(field('Name').value).toBe('Ada King')
})

it('shows a refusal of the server under its field, keeps the input unsaved, and sends it once', async () => {
  await openContactSheet()
  await user.click(screen.getByRole('button', { name: 'Add email' }))
  await user.type(field('Email address 2'), 'Grace@Contoso.com')
  refuseNextUpdateWith = { status: 409, body: { error: 'conflict', message: 'grace@contoso.com belongs to another contact.' } }
  await user.tab()

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('grace@contoso.com belongs to another contact.')
  expect(alert.closest('fieldset')).not.toBeNull()
  expect(saveStatus()).toBe('Not saved: see the message under the field.')
  // The list of addresses is sent whole.
  expect(updateInputs).toEqual([{ id: 7, emails: ['ada@contoso.com', 'Grace@Contoso.com'] }])

  // Another field saved reads the contact again: the refused address and its message both stay.
  await user.type(field('Phone'), '0102030405')
  await user.tab()
  await waitFor(() => expect(updateInputs).toHaveLength(2))
  await waitFor(() => expect(field('Phone').value).toBe('0102030405'))
  expect(field('Email address 2').value).toBe('Grace@Contoso.com')
  expect(screen.getByRole('alert').textContent).toBe('grace@contoso.com belongs to another contact.')

  // Leaving the refused address again, unchanged, does not send it again.
  await user.click(field('Email address 2'))
  await user.tab()
  expect(updateInputs).toHaveLength(2)
})

it('does not send an invalid field: its message shows and the input stays', async () => {
  await openContactSheet()
  await user.clear(field('Name'))
  await user.tab()

  expect((await screen.findByRole('alert')).textContent).toBe('Enter a name.')
  expect(field('Name').value).toBe('')
  expect(updateInputs).toEqual([])

  // Typing the saved value back takes the message away, and the same mistake made again shows it again.
  await user.type(field('Name'), 'Ada Lovelace')
  await user.tab()
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  await user.clear(field('Name'))
  await user.tab()
  await screen.findByRole('alert')
  expect(updateInputs).toEqual([])
})

it('keeps what is typed in a field while its save is on its way', async () => {
  let answerUpdate = () => {}
  answerUpdates = new Promise((resolve) => { answerUpdate = resolve })
  await openContactSheet()
  await user.type(field('Phone'), '0102')
  await user.tab()
  await waitFor(() => expect(saveStatus()).toBe('Saving…'))
  await user.type(field('Phone'), '030405')

  await act(async () => answerUpdate())
  await waitFor(() => expect(saveStatus()).toBe('Saved'))
  expect(field('Phone').value).toBe('0102030405')
  await user.tab()
  await waitFor(() => expect(updateInputs).toEqual([{ id: 7, phone: '0102' }, { id: 7, phone: '0102030405' }]))
})

it('saves what was typed on a contact when another is opened, and leaves it out of that one', async () => {
  const otherContact = { ...contactOnServer, id: 8, name: 'Grace Hopper' }
  // Already read: the sheet shows it at once, with no "Loading…" in between to unmount the form.
  queryClient.setQueryData(actionQuery('contact.get', { id: 8 }).queryKey, { contact: otherContact })
  await openContactSheet()
  await user.type(field('Notes'), 'About Ada alone')

  contactOnServer = otherContact
  // No blur: the field still has the focus when its form goes away.
  fireEvent.click(screen.getByText('Open contact 8'))
  await waitFor(() => expect(field('Name').value).toBe('Grace Hopper'))
  expect(field('Notes').value).toBe('')
  await waitFor(() => expect(updateInputs).toEqual([{ id: 7, notes: 'About Ada alone' }]))
})
