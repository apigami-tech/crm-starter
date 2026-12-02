import { MutationCache, QueryClient } from '@tanstack/react-query'
import { httpStatusOf } from './api'

export const queryClient = new QueryClient({
  // The one invalidation rule: after any write, everything on screen is read again. No cache key to choose.
  mutationCache: new MutationCache({ onSettled: () => queryClient.invalidateQueries() }),
  defaultOptions: {
    queries: {
      // A read is tried again only where trying again can help: a network failure, which has no status, and
      // a 503. A write is never retried, the default for mutations: the first attempt may have been applied.
      retry: (failureCount, error) => {
        const status = httpStatusOf(error)
        return failureCount < 2 && (status === undefined || status === 503)
      },
    },
  },
})
