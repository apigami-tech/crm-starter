// The contract of the team actions. `people` is both the guest list of the CRM and what a contact's owner
// points to: a person is invited by email, and joins the first time they open the CRM.
import { z } from 'zod'
import { emailSchema } from './email'

const personIdSchema = z.number().int().positive()

export const personSchema = z.object({
  id: personIdSchema,
  email: z.string(),
  // Null until the person has opened the CRM, or while their Apigami account has no name.
  name: z.string().nullable(),
  has_joined: z.boolean(),
})
export type Person = z.infer<typeof personSchema>

export const meGetInputSchema = z.object({})
export const meGetOutputSchema = z.object({ person: personSchema })

export const personListInputSchema = z.object({})
export const personListOutputSchema = z.object({ people: z.array(personSchema) })

// Inviting an address already on the list answers that person.
export const personInviteInputSchema = z.object({ email: emailSchema })
export const personInviteOutputSchema = z.object({ person: personSchema })

// Nobody removes themself, so the list never empties; the contacts the person owned lose their owner.
export const personRemoveInputSchema = z.object({ id: personIdSchema })
export const personRemoveOutputSchema = z.object({ removed_id: personIdSchema })
