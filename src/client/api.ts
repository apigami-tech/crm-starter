import { queryOptions } from '@tanstack/react-query'
import type { ActionInput, ActionName, ActionOutput } from '@/shared/actions'

// The one way a page calls the server. apigami.call carries the person's session, which a plain fetch to
// /api/ would not in the side panel, and a call sent before apigami.ready() is refused.
export const api = async <Name extends ActionName>(action: Name, input: ActionInput<Name>) => {
  await apigami.ready()
  return (await apigami.call(action, input)) as ActionOutput<Name>
}

/** A read: `useQuery(actionQuery('contact.get', { id }))`. Its cache key is the action and its input. */
export const actionQuery = <Name extends ActionName>(action: Name, input: ActionInput<Name>) =>
  queryOptions({ queryKey: [action, input], queryFn: () => api(action, input) })

/** The HTTP status of a refused call; undefined when the network failed before any answer. */
export const httpStatusOf = (error: unknown) => (error as { status?: number } | null)?.status

/** The sentence the server answered a refused call with, to show the person as it is. */
export const errorMessageOf = (error: unknown) => {
  const message = (error as { body?: { message?: unknown } } | null)?.body?.message
  return typeof message === 'string' ? message : 'Something went wrong. Check your connection and try again.'
}
