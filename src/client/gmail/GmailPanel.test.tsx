// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryClient } from '@/client/query-client'
import type { ActionOutput } from '@/shared/actions'
import { GmailPanel } from './GmailPanel'

type TabState = { url: string | null; tab_id: number | null }
type Correspondent = ActionOutput<'gmail.list_correspondents'>['correspondents'][number]

// A tab whose conversation is with whoever `correspondentsByUrl` names for its address, and a CRM with one contact.
let correspondentsByUrl: Record<string, Correspondent[]>
let calls: { action: string; input: unknown }[]
let changeTab: (state: TabState) => void
const INBOX_URL = 'https://mail.google.com/mail/u/0/#inbox'
const KNOWN_URL = `${INBOX_URL}/known`
const UNKNOWN_URL = `${INBOX_URL}/unknown`

const stubApigami = (state: TabState) => {
  const apigamiStub = {
    state,
    ready: async () => {},
    onChange: (listener: (state: TabState) => void) => {
      changeTab = (nextState) => { apigamiStub.state = nextState; listener(nextState) }
      return () => {}
    },
    call: async (action: string, input: { name?: string; emails?: string[]; url?: string }) => {
      calls.push({ action, input })
      if (action === 'gmail.list_correspondents') return { correspondents: correspondentsByUrl[input.url!] ?? [] }
      if (action === 'contact.get') {
        return {
          contact: {
            id: 7, name: 'Ada Lovelace', emails: ['ada@contoso.com'], phone: '0102030405', notes: null, status: 'customer',
            owner_person_id: null, owner_name: null, follow_up_on: null, created_at: '2026-11-02T09:00:00.000Z', updated_at: '2026-11-02T09:00:00.000Z',
          },
        }
      }
      if (action === 'contact.list_messages') return { threads: [], contact_emails: [], next_cursor: null }
      if (action === 'mailbox.list') return { mailboxes: [{ connection_id: 'con_1', email: 'grace@contoso.com', status: 'active' }] }
      if (action !== 'contact.create') throw new Error(`unexpected action ${action}`)
      correspondentsByUrl[UNKNOWN_URL] = [{ email: input.emails![0]!, name: input.name!, contact: { id: 7, name: input.name! } }]
      return { contact: { id: 7 }, outcome: 'created' }
    },
  }
  vi.stubGlobal('apigami', apigamiStub)
}

beforeEach(() => {
  calls = []
  correspondentsByUrl = {
    [KNOWN_URL]: [{ email: 'ada@contoso.com', name: 'Ada', contact: { id: 7, name: 'Ada Lovelace' } }],
    [UNKNOWN_URL]: [{ email: 'hedy@contoso.com', name: 'Hedy Lamarr', contact: null }],
  }
})

afterEach(() => {
  cleanup()
  queryClient.clear()
})

const user = userEvent.setup()
const openPanel = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/gmail']}>
        <GmailPanel />
      </MemoryRouter>
    </QueryClientProvider>,
  )

it('shows the contact of the conversation open in the tab, read by the tab the panel is on', async () => {
  stubApigami({ url: KNOWN_URL, tab_id: 42 })
  openPanel()

  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Ada Lovelace')
  expect(screen.getByText('Customer')).toBeTruthy()
  expect(screen.getByText('ada@contoso.com · 0102030405')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open in CRM' }).getAttribute('href')).toBe('/contacts/7')
  expect(await screen.findByText(/No emails found with this contact/)).toBeTruthy()
  expect(calls[0]).toEqual({ action: 'gmail.list_correspondents', input: { tab_id: 42, url: KNOWN_URL } })
  expect(screen.queryByRole('button', { name: 'Create contact' })).toBeNull()
})

it('offers to create the contact of someone unknown, with their name and address, and creates nothing before the click', async () => {
  stubApigami({ url: UNKNOWN_URL, tab_id: 42 })
  openPanel()

  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Hedy Lamarr')
  expect(screen.getByText('hedy@contoso.com')).toBeTruthy()
  expect(calls.some((call) => call.action === 'contact.create')).toBe(false)

  await user.click(screen.getByRole('button', { name: 'Create contact' }))
  // The correspondents are read again after the write: the person is now a contact.
  await screen.findByRole('link', { name: 'Open in CRM' })
  expect(calls.filter((call) => call.action === 'contact.create').map((call) => call.input))
    .toEqual([{ name: 'Hedy Lamarr', emails: ['hedy@contoso.com'] }])
})

it('follows the tab to another conversation without a reload', async () => {
  stubApigami({ url: KNOWN_URL, tab_id: 42 })
  openPanel()
  await screen.findByText('Ada Lovelace')

  act(() => changeTab({ url: UNKNOWN_URL, tab_id: 42 }))
  // The previous correspondent is gone at once, before the new answer.
  expect(screen.queryByText('Ada Lovelace')).toBeNull()
  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Hedy Lamarr')
})

it('asks to open a conversation when the tab shows none, and reads again on "Refresh"', async () => {
  stubApigami({ url: INBOX_URL, tab_id: 42 })
  openPanel()
  await screen.findByText('Open a conversation to see who it is with.')

  correspondentsByUrl[INBOX_URL] = correspondentsByUrl[UNKNOWN_URL]!
  await user.click(screen.getByRole('button', { name: 'Refresh' }))
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Hedy Lamarr'))
})

it('still reads the conversation when Apigami names no tab, by the address of the panel', async () => {
  stubApigami({ url: KNOWN_URL, tab_id: null })
  openPanel()

  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Ada Lovelace')
  expect(calls[0]).toEqual({ action: 'gmail.list_correspondents', input: { tab_id: null, url: KNOWN_URL } })
})

it('reads no tab when it is opened as a full page', () => {
  stubApigami({ url: null, tab_id: null })
  openPanel()

  expect(screen.getByText('This panel shows beside a conversation in Gmail.')).toBeTruthy()
  expect(calls).toEqual([])
})
