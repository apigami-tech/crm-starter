import type { Context } from 'hono'
import { actions, type ActionName, type ValidatedActionInput } from '@/shared/actions'

/** A refusal the caller can act on. Thrown from anywhere in a route, answered as `{ error, message }` by src/server.ts. */
export class ActionError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 502 | 503
  /** With 503: answered as Retry-After, which makes a queue run the task again later with no failure counted. */
  readonly retryAfterSeconds?: number

  constructor(status: ActionError['status'], message: string, retryAfterSeconds?: number) {
    super(message)
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/** The `error` code answered beside the sentence, one per status. */
export const ERROR_CODE_OF_STATUS: Record<ActionError['status'], string> = {
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  502: 'provider_unavailable',
  503: 'temporarily_unavailable',
}

// `emails[2]`, `limit`; the body itself when the path is empty.
const fieldNameOf = (path: PropertyKey[]) => (
  path.map((key) => (typeof key === 'number' ? `[${key}]` : `.${String(key)}`)).join('').replace(/^\./, '') || 'the input'
)

/** The JSON body, validated by the action's input schema, or a 400 giving each wrong field with its zod message. */
export const inputOf = async <Name extends ActionName>(c: Context, action: Name) => {
  const parsed = actions[action].input.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) {
    throw new ActionError(400, parsed.error.issues.map((issue) => `${fieldNameOf(issue.path)}: ${issue.message}`).join(' '))
  }
  return parsed.data as ValidatedActionInput<Name>
}
