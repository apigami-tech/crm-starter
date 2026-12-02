// The contract of the contact actions: one zod schema per input and output, read by the server, the forms and
// the manifest test. Nothing under src/shared/ imports anything but zod, so the server and the pages both import it.
import { z } from 'zod'
import { emailSchema } from './email'

export const CONTACT_STATUSES = ['new', 'in_discussion', 'customer', 'lost'] as const
export const contactStatusSchema = z.enum(CONTACT_STATUSES)
export type ContactStatus = z.infer<typeof contactStatusSchema>

export const CONTACT_STATUS_LABELS: Record<ContactStatus, string> = {
  new: 'New',
  in_discussion: 'In discussion',
  customer: 'Customer',
  lost: 'Lost',
}

export const CONTACT_SORT_KEYS = ['created_at', 'name', 'follow_up_on'] as const

/** A deleted contact can be restored for this long, then the daily purge erases it. */
export const DELETED_CONTACT_RETENTION_DAYS = 30

/** How many ids one contact.delete or contact.restore takes: the page sends a larger selection in several calls. */
export const MAX_CONTACT_IDS_PER_CALL = 500

export const CONTACT_LIST_PAGE_SIZE = 50

// A text input that was emptied holds '', which means "no value": it is stored as null.
const optionalTextSchema = (maxLength: number) =>
  z.string().trim().max(maxLength).transform((text) => (text === '' ? null : text)).nullable()

const contactIdSchema = z.number().int().positive()
const contactIdsSchema = z.array(contactIdSchema).min(1).max(MAX_CONTACT_IDS_PER_CALL)

// What a person edits on a contact, one field of each kind. The contact form validates with this schema.
export const contactFieldsSchema = z.object({
  // The one field with messages of its own: the form shows them as they are, and so does a refusal of the server.
  name: z.string().trim().min(1, 'Enter a name.').max(200, 'Keep the name under 200 characters.'),
  emails: z.array(emailSchema).max(20),
  phone: optionalTextSchema(50),
  notes: optionalTextSchema(20_000),
  status: contactStatusSchema,
  owner_person_id: z.number().int().positive().nullable(),
  // A date with no time of day, YYYY-MM-DD: never converted to a time zone.
  follow_up_on: z.iso.date().nullable(),
})
export type ContactFields = z.output<typeof contactFieldsSchema>

/** A contact nobody has filled yet: what the creation form opens on, and what contact.create gives a field left out. */
export const NEW_CONTACT_FIELDS: ContactFields = {
  name: '',
  emails: [],
  phone: null,
  notes: null,
  status: 'new',
  owner_person_id: null,
  follow_up_on: null,
}

export const contactSchema = z.object({
  id: contactIdSchema,
  name: z.string(),
  emails: z.array(z.string()),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  status: contactStatusSchema,
  owner_person_id: z.number().int().nullable(),
  // The owner's name, or their email while they have not joined: what the id stands for, read with it.
  owner_name: z.string().nullable(),
  follow_up_on: z.string().nullable(),
  // Instants are ISO 8601 in UTC, written by the server.
  created_at: z.string(),
  updated_at: z.string(),
})
export type Contact = z.infer<typeof contactSchema>

// A contact in a list: without its notes, the one long text, which contact.get answers.
export const contactSummarySchema = contactSchema.omit({ notes: true })

// Every filter is a string, an enum or an id, so that the list page keeps them in its address.
const contactFilters = {
  query: z.string().trim().max(200).optional(),
  status: contactStatusSchema.optional(),
  owner_person_id: z.number().int().positive().optional(),
}

export const contactListInputSchema = z.object({
  ...contactFilters,
  sort_by: z.enum(CONTACT_SORT_KEYS).default('created_at'),
  sort_direction: z.enum(['asc', 'desc']).default('desc'),
  cursor: z.string().max(2000).optional(),
  limit: z.number().int().min(1).max(100).default(CONTACT_LIST_PAGE_SIZE),
})
export const contactListOutputSchema = z.object({
  contacts: z.array(contactSummarySchema),
  next_cursor: z.string().nullable(),
  // Every contact the filters match, whatever the page.
  total: z.number().int(),
})

// "Select all" asks the server for the ids the same filters match, beyond the page shown.
export const contactListIdsInputSchema = z.object(contactFilters)
export const contactListIdsOutputSchema = z.object({ ids: z.array(contactIdSchema) })

export const contactGetInputSchema = z.object({ id: contactIdSchema })
export const contactGetOutputSchema = z.object({ contact: contactSchema })

// Only the name is required: a field left out takes its value of NEW_CONTACT_FIELDS.
export const contactCreateInputSchema = contactFieldsSchema.partial().required({ name: true })
export const contactCreateOutputSchema = z.object({
  contact: contactSchema,
  // `found` and `restored`: one of the addresses already belonged to a contact, which is answered unchanged.
  outcome: z.enum(['created', 'found', 'restored']),
})

// Only the fields sent change; `emails`, when sent, replaces the whole list.
export const contactUpdateInputSchema = contactFieldsSchema.partial().extend({ id: contactIdSchema })
export const contactUpdateOutputSchema = z.object({ contact: contactSchema })

export const contactDeleteInputSchema = z.object({ ids: contactIdsSchema })
export const contactDeleteOutputSchema = z.object({ deleted_ids: z.array(contactIdSchema) })

export const contactRestoreInputSchema = z.object({ ids: contactIdsSchema })
export const contactRestoreOutputSchema = z.object({ restored_ids: z.array(contactIdSchema) })

// Run by the daily cron alone, never by a person.
export const purgeInputSchema = z.object({})
export const purgeOutputSchema = z.object({ purged_contact_count: z.number().int(), purged_message_count: z.number().int() })
