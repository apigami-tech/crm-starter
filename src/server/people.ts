import { Hono } from 'hono'
import type { ActionOutput } from '@/shared/actions'
import type { AppEnvironment } from './environment'
import { PERSON_COLUMNS, personOfRow, type PersonRow } from './identity'
import { ActionError, inputOf } from './validation'

// Who is on the team is decided here and enforced by identifyCaller, which refuses a caller whose email has
// no row in `people`. Every member may invite and remove: the app has no roles.
export const personRoutes = new Hono<AppEnvironment>()

personRoutes.post('/api/person/list', async (c) => {
  await inputOf(c, 'person.list')
  const { results } = await c.env.DB.prepare(`select ${PERSON_COLUMNS} from people order by id`).all<PersonRow>()
  return c.json({ people: results.map(personOfRow) } satisfies ActionOutput<'person.list'>)
})

personRoutes.post('/api/person/invite', async (c) => {
  const input = await inputOf(c, 'person.invite')
  // Find or create in one transaction: the unique index on email decides, so two invitations of the same
  // address at the same moment still leave one person.
  const [, { results }] = await c.env.DB.batch<PersonRow>([
    c.env.DB.prepare('insert into people (email, created_at) values (?1, ?2) on conflict (email) do nothing')
      .bind(input.email, new Date().toISOString()),
    c.env.DB.prepare(`select ${PERSON_COLUMNS} from people where email = ?1`).bind(input.email),
  ])
  return c.json({ person: personOfRow(results[0]) } satisfies ActionOutput<'person.invite'>)
})

personRoutes.post('/api/person/remove', async (c) => {
  const input = await inputOf(c, 'person.remove')
  if (input.id === c.var.person.id) {
    throw new ActionError(409, 'You cannot remove yourself: ask another person of the team to do it.')
  }
  // The contacts this person owned lose their owner through `on delete set null`. The caller must still be
  // on the team when the row goes: two people removing each other at once would otherwise empty it.
  const removed = await c.env.DB.prepare(
    'delete from people where id = ?1 and exists (select 1 from people where id = ?2) returning id',
  ).bind(input.id, c.var.person.id).first<{ id: number }>()
  if (!removed) throw new ActionError(404, 'No such person.')
  return c.json({ removed_id: removed.id } satisfies ActionOutput<'person.remove'>)
})
