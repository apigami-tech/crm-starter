import { z } from 'zod'

// An address is stored and compared in one canonical form, trimmed and lowercased, computed here and nowhere else.
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254))
