// The contract of the global search, behind the command palette and the search tool of the app's MCP server.
import { z } from 'zod'

// The characters that open and close a matched word inside `snippet`. The page turns them into <mark>
// elements; the snippet is plain text and is never inserted as HTML.
export const SNIPPET_MATCH_START = '\u0002'
export const SNIPPET_MATCH_END = '\u0003'

export const searchQueryInputSchema = z.object({
  query: z.string().trim().min(2).max(200),
  limit: z.number().int().min(1).max(20).default(5),
})
export const searchQueryOutputSchema = z.object({
  contacts: z.array(z.object({
    contact_id: z.number().int(),
    name: z.string(),
    emails: z.array(z.string()),
    snippet: z.string(),
  })),
  // The mails found, each with one contact it was exchanged with: the page opens that contact.
  messages: z.array(z.object({
    message_id: z.number().int(),
    contact_id: z.number().int(),
    contact_name: z.string(),
    subject: z.string(),
    sent_at: z.string(),
    snippet: z.string(),
  })),
})
