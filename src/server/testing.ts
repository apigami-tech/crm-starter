// What the server's tests stand on: the real migrations in an in-memory SQLite, and a call of an action as
// Apigami relays it. Imported by *.test.ts files only.
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { vi } from 'vitest'
import app from '@/server'
import type { ActionInput, ActionName } from '@/shared/actions'
import type { Database, DatabaseStatement } from './database'

const MIGRATIONS_DIRECTORY = new URL('../../migrations/', import.meta.url)

/** An empty database with every migration applied, behind the same API as `env.DB`. */
export const createTestDatabase = (): Database => {
  const sqlite = new DatabaseSync(':memory:')
  for (const fileName of readdirSync(MIGRATIONS_DIRECTORY).sort()) {
    sqlite.exec(readFileSync(new URL(fileName, MIGRATIONS_DIRECTORY), 'utf8'))
  }

  const statementOf = (sql: string, values: (string | number | null)[]): DatabaseStatement => {
    const rows = <Row>() => sqlite.prepare(sql).all(...values) as Row[]
    return {
      bind: (...boundValues) => statementOf(sql, boundValues),
      all: async <Row>() => ({ results: rows<Row>() }),
      first: async <Row>() => rows<Row>()[0] ?? null,
      run: async () => rows(),
    }
  }

  return {
    prepare: (sql) => statementOf(sql, []),
    batch: async <Row>(statements: DatabaseStatement[]) => {
      sqlite.exec('begin')
      try {
        const results = []
        for (const statement of statements) results.push(await statement.all<Row>())
        sqlite.exec('commit')
        return results
      } catch (error) {
        sqlite.exec('rollback')
        throw error
      }
    },
  }
}

/**
 * Who GET /v1/me names for the call, or `null` for a request without a valid run token. `startedBy` is set for
 * a run Apigami starts itself, which changes the credential kind the request carries.
 */
export type TestCaller = {
  user_ref: string | null
  identity: { name: string | null; email: string } | null
  startedBy?: 'cron' | 'subscription' | 'task'
} | null

/** A run of the app's schedule: it serves nobody and, unlike a page's call, carries no credential kind. */
export const cronCaller: TestCaller = { user_ref: null, identity: null, startedBy: 'cron' }

/** The delivery of an event to a subscribed action: it serves nobody either, under the credential kind `run`. */
export const eventCaller: TestCaller = { user_ref: null, identity: null, startedBy: 'subscription' }

/** A task of a queue, run for the member it names, with no credential kind. */
export const taskCallerFor = (userRef: string): TestCaller => ({ user_ref: userRef, identity: null, startedBy: 'task' })

/** Answers what the action fetches besides GET /v1/me: `createFakeOutside().fetch`. */
type OutsideFetch = (request: Request, caller: NonNullable<TestCaller>) => Response | Promise<Response>

/**
 * Calls an action as `caller`, the way a page does, or Apigami itself for a caller with `startedBy`, and
 * answers its status, headers and JSON body.
 */
export const callAction = async <Name extends ActionName>(
  database: Database,
  caller: TestCaller,
  action: Name,
  input: ActionInput<Name>,
  outsideFetch?: OutsideFetch,
) => {
  vi.stubGlobal('fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const request = new Request(resource, init)
    if (request.url !== 'https://api.test/v1/me') {
      if (!caller || !outsideFetch) throw new Error(`unexpected fetch of ${request.url}`)
      return outsideFetch(request, caller)
    }
    return caller
      ? Response.json({ user_ref: caller.user_ref, identity: caller.identity, caller_app_id: 'app_test' })
      : Response.json({ error: 'bad run token' }, { status: 401 })
  })
  const credential = { cron: null, task: null, subscription: 'run', page: 'session' }[caller?.startedBy ?? 'page']
  const response = await app.request(
    `/api/${action.replaceAll('.', '/')}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Apigami-Run': 'run_test', ...(credential ? { 'x-apigami-credential': credential } : {}) },
      body: JSON.stringify(input),
    },
    { DB: database, APIGAMI_API_URL: 'https://api.test', APIGAMI_APP_ID: 'app_test' },
  )
  return { status: response.status, headers: response.headers, body: await response.json() }
}

type FakeTask = { queue: string; id: string; action: ActionName; user_ref: string; payload: Record<string, unknown> }
type FakeMail = Record<string, unknown> & { id: string }

/**
 * What the server calls outside itself, in the shapes of production: Mails et agenda (connections, mails,
 * sending), Apigami's queues and the browser operation of the Gmail panel. A test fills its fields, hands
 * `fetch` to callAction, then reads what was queued or sent.
 */
export const createFakeOutside = () => {
  const outside = {
    /** What POST /connection/list answers each person. */
    connectionsByUserRef: {} as Record<string, unknown[]>,
    /** The mails of each mailbox, as message.get answers them with their headers. */
    mailsByGrantId: {} as Record<string, FakeMail[]>,
    /** Which grants each person may read: any other answers 404, as for a mailbox that is not theirs. */
    grantIdsByUserRef: {} as Record<string, string[]>,
    mailsPerPage: 50,
    isIndexComplete: true,
    /** Every sending that left, one per Idempotency-Key header. */
    sentMails: [] as { grant_id: string; idempotency_key: string; body: Record<string, unknown> }[],
    /** The queues that exist: adding a task to another answers `unknown queue`, as in a new environment. */
    queueSettingsByName: {} as Record<string, Record<string, unknown>>,
    waitingTasks: [] as FakeTask[],
    /** The participants tabs.read finds in the tab, or null on the list of mails, where only the title matches. */
    gmailTabHtml: null as string | null,
    /** What tabs.list answers, and the parameters of each tabs.read. */
    gmailTabs: [] as { id: number; url: string; active: boolean }[],
    tabReads: [] as { tabId?: number; selector: string }[],
  }

  const fetchOutside: OutsideFetch = async (request, caller) => {
    const url = new URL(request.url)
    const body = request.method === 'POST' || request.method === 'PUT' ? await request.json() : null

    if (url.origin === 'https://api.test') {
      // Apigami's own routes take the run token, which a plain fetch to a sub-app never carries.
      if (request.headers.get('Authorization') !== 'Bearer run_test') return Response.json({ error: 'bad run token' }, { status: 401 })
      const queueName = url.pathname.match(/^\/v1\/apps\/app_test\/queues\/(\w+)$/)?.[1]
      if (queueName && request.method === 'PUT') {
        outside.queueSettingsByName[queueName] = body
        return Response.json({ queue: queueName })
      }
      if (url.pathname === '/v1/apps/app_test/tasks') {
        const tasks: FakeTask[] = body.tasks
        if (tasks.some((task) => !outside.queueSettingsByName[task.queue])) return Response.json({ error: 'unknown queue' }, { status: 400 })
        if (caller.user_ref !== null && tasks.some((task) => task.user_ref !== caller.user_ref)) {
          return Response.json({ error: 'user_ref is outside this run' }, { status: 403 })
        }
        // A task added again while it waits replaces itself.
        const addedIds = new Set(tasks.map((task) => task.id))
        outside.waitingTasks = [...outside.waitingTasks.filter((task) => !addedIds.has(task.id)), ...tasks]
        return Response.json({ queued: [...addedIds], replaced: [], refused: [], running: [] })
      }
      if (url.pathname === '/call' && body.op === 'tabs.list') return Response.json({ result: { tabs: outside.gmailTabs } })
      if (url.pathname === '/call' && body.op === 'tabs.read') {
        outside.tabReads.push(body.params)
        const content = `<title>Inbox - ana.lopez@contoso.com</title>${outside.gmailTabHtml ?? ''}`
        return Response.json({ result: { tabId: body.params.tabId, content, truncated: false } })
      }
    }

    if (url.origin === 'https://email-calendar.apigami.tech' && caller.user_ref !== null) {
      if (request.headers.has('Authorization')) throw new Error('a sub-app is called with no header of ours')
      if (url.pathname === '/connection/list') {
        return Response.json({ items: outside.connectionsByUserRef[caller.user_ref] ?? [], next_cursor: null })
      }
      const [, grantId, mailId] = url.pathname.match(/^\/v3\/grants\/([^/]+)\/messages(?:\/([^/]+))?$/) ?? []
      if (!outside.grantIdsByUserRef[caller.user_ref]?.includes(grantId)) {
        return Response.json({ error: { type: 'not_found_error', message: 'Grant not found' } }, { status: 404 })
      }
      const mails = outside.mailsByGrantId[grantId] ??= []
      if (mailId === 'send') {
        // What the sub-app reads the key from; a sending without it always leaves.
        const idempotencyKey = request.headers.get('Idempotency-Key') ?? `none-${outside.sentMails.length}`
        const isAlreadySent = outside.sentMails.some((sentMail) => sentMail.idempotency_key === idempotencyKey)
        if (!isAlreadySent) {
          outside.sentMails.push({ grant_id: grantId, idempotency_key: idempotencyKey, body })
          // A new mail names no mail replied to, and starts a conversation of its own.
          const repliedMail = mails.find((mail) => mail.id === body.reply_to_message_id)
          const repliedMessageId = (repliedMail?.headers as { name: string; value: string }[] | undefined)?.find((header) => header.name === 'Message-ID')!.value
          mails.push({
            id: `sent-${idempotencyKey}`, grant_id: grantId, subject: body.subject, from: [{ email: 'ana@contoso.com', name: 'Ana López' }],
            to: body.to, date: 1_795_200_000, snippet: body.body, body: body.body, folders: ['SENT'],
            headers: [
              { name: 'Message-Id', value: `<sent-${idempotencyKey}@contoso.com>` },
              ...(repliedMessageId ? [{ name: 'In-Reply-To', value: repliedMessageId }, { name: 'References', value: repliedMessageId }] : []),
            ],
          })
        }
        // The answer of a sending carries no header.
        const { headers, ...sentMail } = mails.find((mail) => mail.id === `sent-${idempotencyKey}`)!
        return Response.json({ request_id: 'req_test', data: sentMail })
      }
      if (mailId !== undefined) {
        const mail = mails.find((candidate) => candidate.id === mailId)
        return mail
          ? Response.json({ request_id: 'req_test', data: mail })
          : Response.json({ error: { type: 'not_found_error', message: 'Message not found' } }, { status: 404 })
      }
      // message.list: the mails that name one of any_email, a page at a time, its cursor a position.
      const emails = url.searchParams.get('any_email')!.split(',')
      const matchingMails = mails.filter((mail) => (
        ['from', 'to', 'cc', 'bcc'].some((role) => ((mail[role] ?? []) as { email: string }[]).some(({ email }) => emails.includes(email)))
      ))
      const start = Number(url.searchParams.get('page_token') ?? 0)
      const end = start + outside.mailsPerPage
      return Response.json(
        { request_id: 'req_test', data: matchingMails.slice(start, end), next_cursor: end < matchingMails.length ? String(end) : null },
        { headers: { 'X-Email-Calendar-Index': outside.isIndexComplete ? 'complete' : 'incomplete' } },
      )
    }
    throw new Error(`unexpected fetch of ${request.method} ${request.url}`)
  }
  return Object.assign(outside, { fetch: fetchOutside })
}

/**
 * Runs every waiting task the way a queue does, each for its member, following X-Apigami-Continue until a
 * task ends, and answers each run. A task answered 503 is dropped here: Apigami would run it again later.
 */
export const runWaitingTasks = async (database: Database, outside: ReturnType<typeof createFakeOutside>) => {
  const runs = []
  while (outside.waitingTasks.length > 0) {
    const task = outside.waitingTasks.shift()!
    const run = await callAction(database, taskCallerFor(task.user_ref), task.action, task.payload as never, outside.fetch)
    runs.push({ task, ...run })
    const nextPayload = run.headers.get('X-Apigami-Continue')
    if (run.status === 200 && nextPayload) outside.waitingTasks.unshift({ ...task, payload: JSON.parse(nextPayload) })
  }
  return runs
}
