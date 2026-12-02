import { Hono } from 'hono'
import type { ActionOutput } from '@/shared/actions'
import type { AppEnvironment } from './environment'
import { inputOf } from './validation'

export const meRoutes = new Hono<AppEnvironment>()

meRoutes.post('/api/me/get', async (c) => {
  await inputOf(c, 'me.get')
  return c.json({ person: c.var.person } satisfies ActionOutput<'me.get'>)
})
