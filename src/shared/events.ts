import { z } from 'zod'

// What a subscribed action receives: one event of an application under this one. `app_id` is the application
// that emitted it, `user_ref` the person it is about, `data` whatever that application wrote, null once erased.
// `data` is validated by the action, after `app_id`: another connector emits the same type with another shape,
// and an input refused with a 400 is delivered again until Apigami disables the subscription.
export const eventSchema = z.object({
  type: z.string(),
  app_id: z.string(),
  user_ref: z.string().nullable(),
  data: z.unknown(),
})
