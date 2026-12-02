import { createMiddleware } from 'hono/factory'
import { emailSchema } from '@/shared/email'
import type { Person } from '@/shared/people'
import type { Database } from './database'
import type { AppEnvironment } from './environment'
import { ActionError } from './validation'

/** What GET /v1/me answers under the token of a request, as far as this app reads it. */
type Run = {
  /** Null on a run that serves nobody, the cron's. */
  user_ref: string | null
  /** Null until the person has granted the `identity` permission. */
  identity: { name: string | null; email: string } | null
  caller_app_id: string | null
}

export type PersonRow = { id: number; email: string; name: string | null; user_ref: string | null }
export const PERSON_COLUMNS = 'id, email, name, user_ref'

export const personOfRow = (row: PersonRow): Person => ({
  id: row.id,
  email: row.email,
  name: row.name,
  has_joined: row.user_ref !== null,
})

// The first person to open the CRM enters an empty team; anyone else must have been invited by email.
// Their name and user_ref are refreshed on the way, and all three statements are one transaction.
const enterTeam = async (database: Database, userRef: string, identity: NonNullable<Run['identity']>) => {
  const email = emailSchema.parse(identity.email)
  const [, , { results }] = await database.batch<PersonRow>([
    database.prepare(
      'insert into people (email, created_at) select ?1, ?2 where not exists (select 1 from people)',
    ).bind(email, new Date().toISOString()),
    database.prepare(
      `update people set user_ref = ?2, name = coalesce(?3, name)
       where email = ?1 and (user_ref is not ?2 or name is not coalesce(?3, name))`,
    ).bind(email, userRef, identity.name),
    database.prepare(`select ${PERSON_COLUMNS} from people where email = ?1`).bind(email),
  ])
  return results[0] ? personOfRow(results[0]) : null
}

// Who calls is read from GET /v1/me under the request's own token, never from its input or another header:
// it is the one rule that holds for a page, a tool of the MCP server, a trial with app_run and a cron alike.
export const identifyCaller = createMiddleware<AppEnvironment>(async (c, next) => {
  const me = await fetch(`${c.env.APIGAMI_API_URL}/v1/me`, {
    headers: { Authorization: `Bearer ${c.req.header('X-Apigami-Run')}` },
  })
  if (!me.ok) throw new ActionError(401, 'This action answers a request Apigami relays, with its run token.')
  const run: Run = await me.json()

  if (c.req.path.startsWith('/api/internal/')) {
    // A page of this app also calls as the app itself, so the caller alone proves nothing: a request that
    // came through the app's address always carries a credential kind, which a cron and a task never do.
    const credential = c.req.header('x-apigami-credential')
    const isStartedByApigami = (credential === undefined || credential === 'run') && run.caller_app_id === c.env.APIGAMI_APP_ID
    if (!isStartedByApigami) throw new ActionError(403, 'This action is run by Apigami alone: a schedule, a queue or a subscription.')
    c.set('runUserRef', run.user_ref)
    return next()
  }

  if (!run.user_ref || !run.identity) {
    throw new ActionError(403, 'This action serves a person who shares their name and email with the CRM.')
  }
  const person = await enterTeam(c.env.DB, run.user_ref, run.identity)
  if (!person) throw new ActionError(403, `${run.identity.email} has not been invited to this CRM.`)
  c.set('person', person)
  return next()
})
