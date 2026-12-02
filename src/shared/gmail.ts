// The contract of the side panel on Gmail: who the conversation open in the tab is with.
import { z } from 'zod'

/** The site the side panel shows on, as manifest.json declares it and as the tab is read. */
export const GMAIL_DOMAIN = 'mail.google.com'

// `tab_id` and `url` are apigami.state's: the tab the panel is open on and its address. Apigami names no tab to
// an extension before 0.17.6, nor in app_page_preview: `tab_id` is then null and the tab is found by `url`.
// Answers the addresses of the conversation shown there, without the caller's own, each with its contact when
// one has it; none on the list of mails.
export const gmailListCorrespondentsInputSchema = z.object({ tab_id: z.number().int().nullable(), url: z.string().max(4000) })
export const gmailListCorrespondentsOutputSchema = z.object({
  correspondents: z.array(z.object({
    email: z.string(),
    name: z.string().nullable(),
    contact: z.object({ id: z.number().int(), name: z.string() }).nullable(),
  })),
})
