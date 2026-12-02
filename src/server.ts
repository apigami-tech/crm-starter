// The server of the app: every action is a POST under /api/, so that no route of the pages falls under it.
import { Hono } from 'hono'
import type { AppEnvironment } from './server/environment'
import { contactRoutes } from './server/contacts'
import { gmailRoutes } from './server/gmail'
import { identifyCaller } from './server/identity'
import { mailboxRoutes } from './server/mailboxes'
import { meRoutes } from './server/me'
import { messageRoutes } from './server/messages'
import { personRoutes } from './server/people'
import { searchRoutes } from './server/search'
import { ActionError, ERROR_CODE_OF_STATUS } from './server/validation'

const app = new Hono<AppEnvironment>()

// Apigami calls it after each deployment and once a day, and publishes no version that does not answer.
app.get('/healthz', (c) => c.json({ ok: true }))

app.use('/api/*', identifyCaller)

app.route('/', meRoutes)
app.route('/', contactRoutes)
app.route('/', searchRoutes)
app.route('/', personRoutes)
app.route('/', mailboxRoutes)
app.route('/', messageRoutes)
app.route('/', gmailRoutes)

app.notFound((c) => c.json({ error: 'not_found', message: 'No such action.' }, 404))

app.onError((error, c) => {
  if (error instanceof ActionError) {
    const headers = error.retryAfterSeconds === undefined ? undefined : { 'Retry-After': String(error.retryAfterSeconds) }
    return c.json({ error: ERROR_CODE_OF_STATUS[error.status], message: error.message }, error.status, headers)
  }
  console.error('action failed', error)
  return c.json({ error: 'internal_error', message: 'The action failed; see the application logs.' }, 500)
})

export default app
