import type { Person } from '@/shared/people'
import type { Database } from './database'

/** What every route reads on its context: `c.env` from Apigami, `c.var` from the identity middleware. */
export type AppEnvironment = {
  Bindings: {
    DB: Database
    APIGAMI_API_URL: string
    APIGAMI_APP_ID: string
  }
  Variables: {
    /** The team member calling. Never set under /api/internal/, which serves nobody. */
    person: Person
    /** Under /api/internal/ only: the member a task is run for, null for a cron and for an event received. */
    runUserRef: string | null
  }
}
