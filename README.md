# CRM starter

A starter for a team business app on [Apigami](https://www.apigami.com): contacts, the team, the mails
exchanged with each contact, a reply and a new mail from the contact's record, the connectors page framed
inside the app, and an MCP server for the team's AI assistants. It is written to be copied and extended, by
you or by your AI assistant. Where this file and the code disagree, the code is right.

The platform is documented at <https://www.apigami.com/docs/>, and by the `apigami_docs` tool of the Apigami
MCP server.

## What it does

- **Contacts**: a list sorted, filtered and paginated by the server, its state in the address; a sheet at
  `/contacts/:id` where each field is saved when the person leaves it; several email addresses per contact,
  unique across contacts; bulk deletion with "Undo"; a daily purge of what was deleted 30 days ago.
- **Team**: `people` is the guest list and what a contact's owner points to. The first person to open the CRM
  enters; everyone else is invited by email (`person.invite`). Any member invites and removes. An invitation
  sends nothing: give the person the connect link the Team page shows,
  `https://app.apigami.com/connect?app_id=…`, where they sign in with that email. While the app is `private`,
  only members of your Apigami group can connect: for anyone else, make it `unlisted` first (`app_settings`,
  `visibility`).
- **Mails**: each member attaches a mailbox on the Connectors page. The mails exchanged with an address of a
  contact are copied once for the whole team and shown by conversation in the contact's sheet. Whoever holds
  a mail replies in place, in plain text, and "New email" writes to an address of the contact from a mailbox
  of one's own. Nothing is kept of other mails.
- **Connectors page**: the Connectors hub's own page, in a frame at `/settings/connectors`.
- **Gmail panel**: on `mail.google.com`, the contact of the open conversation, or a button to create it.
- **Search**: two FTS5 indexes, contacts and mails, behind the `Ctrl/Cmd+K` palette and the `search.query` tool.
- **MCP server**: `contact.list`, `.get`, `.create`, `.update`, `.list_messages`, `message.get`, `person.list`
  and `search.query`, plus the tools of the Connectors hub. Once the app is published, people add
  `https://api.eu.apigami.com/mcp/{slug}` to their AI as a custom connector.

## Make it yours

Create your repository from this template, then add the Apigami MCP server, `https://api.eu.apigami.com/mcp`,
to your AI assistant (<https://www.apigami.com/docs/mcp/>): it signs you in to your Apigami account. Install
the Apigami extension in Chrome when it asks. The steps below name its tools.

The Connectors hub is public, available to everyone: nothing to ask for before you write your version.

1. `app_settings` without `app_id` creates the application, and proposes a slug.
2. Replace the slug `acme-crm` in `manifest.json` (`x-apigami.slug`) with it. It is public, and the address of
   the MCP server carries it (`/mcp/{slug}`). Change the titles in `manifest.json` and `index.html` if you want another name.
3. Check it locally, with Node 22.13 or later: the tests use Node's built-in SQLite. There is no lockfile on
   purpose (Apigami resolves the packages itself): use `npm install`, `npm ci` fails.

   ```sh
   npm install
   npm run build   # tsc -b && vite build: the only type check, of the server too
   npm test        # vitest under Node: the server on an in-memory SQLite, the pages, the manifest
   ```

4. `app_version_upload` (or `app_version_write`) writes a version from the sources, never from `dist/`:
   Apigami installs the packages and runs `npm run build` itself.
   `zip -r - . -x 'node_modules/*' 'dist/*' '.git/*' '*.tsbuildinfo'` is the archive to send.
5. `app_run` tries an action on that version, as many times as needed. A trial writes to the production
   database. A trial cannot call a sub-app, only a deployed version carries who calls: before
   `app_deploy`, `mailbox.list` and `message.*` answer 502. Try `contact.*` first, deploy, then try the rest.
6. `app_deploy`, then `app_run` once more on that version, which publishing asks for, and `app_page_preview` to
   look at a page. A page is only seen once deployed: `vite dev` has
   no session and shows nothing. With the Gmail panel, the first preview waits for the person to authorize
   `mail.google.com` in the Apigami window: tell them, or take the panel out first (see "Without the Gmail
   panel").
7. `app_publish`. A new app is `private`, open to the members of your Apigami group only: make it `unlisted`
   (`app_settings`) before inviting anyone else, and give them the connect link, not the app's bare address.

The app declares two sub-apps by their public `app_id`: the Connectors hub (`70dbe736…`) and Mails et agenda
(`7224f3ef…`). `catalog_read` answers the contract of each.

## Where things are

| Path | What it holds |
|---|---|
| `manifest.json` | The app as Apigami reads it: sub-apps, pages, crons, subscriptions, an operation per action. By hand. |
| `migrations/` | The SQLite schema, one numbered file per change. |
| `src/shared/` | The contract: one zod schema per action input and output (`actions.ts` lists them). Imports only zod. |
| `src/server.ts` | The entrypoint: mounts the routes, answers every refusal as `{ error, message }`. |
| `src/server/identity.ts` | The one middleware: who calls, from `GET /v1/me`; the team gate; the guard of `/api/internal/`. |
| `src/server/validation.ts` | `inputOf(c, 'action.name')` and `ActionError(status, sentence)`. |
| `src/server/<object>.ts` | The routes, one file per object (`contacts`, `search`, `people`, `me`, `mailboxes`, `messages`, `gmail`), SQL by hand on `c.env.DB`. |
| `src/server/mail-app.ts` | What is called outside for the mails: four calls to Mails et agenda, `addTasks` for the queues. |
| `src/server/testing.ts` | Tests only: the real migrations in memory, `callAction(…)`, and `createFakeOutside()`: the sub-app, the queues and the browser behind `fetch`. |
| `src/manifest.test.ts` | Fails when `manifest.json`, the routes and the zod schemas stop agreeing. |
| `src/client/api.ts` | `api(action, input)` and `actionQuery(action, input)`: the only way a page calls the server. |
| `src/client/query-client.ts` | Two global rules: invalidate everything after any write; retry reads only. |
| `src/client/<object>/` | The pages (`contacts`, `messages`, `gmail`, `search`, `team`, `connectors`); `App.tsx` holds the routes, `Layout.tsx` the header. |
| `src/client/components/ui/` | shadcn components on Base UI, copied in: leave their style alone. |

An action named `contact.update` is `POST /api/contact/update`: a JSON object in, a JSON object out. A refusal
is `{ "error": "<code>", "message": "<a sentence for the person>" }`, the code following the status: 400
`invalid_request` (the message names each wrong field and what it takes), 401 `unauthenticated`, 403 `forbidden`
(not on the team), 404 `not_found` (nothing by that id), 409 `conflict` (the state forbids it), 502
`provider_unavailable` (the sub-app or the Gmail tab refused), 503 `temporarily_unavailable` with `Retry-After`
(the sub-app is busy or down) or 500 `internal_error` (anything else, written to the application logs).

## The patterns to read

Each is the part that is easy to get wrong. The pitfalls further down give the detail.

### One contract for the server, the pages and the manifest

`src/shared/actions.ts` maps each action to its zod input and output. The route validates with `inputOf`, the
page calls with `api()`, and `src/manifest.test.ts` fails when `manifest.json` describes anything else.

### Who calls, and who is on the team

`src/server/identity.ts`. The caller is read from `GET /v1/me` under the request's run token, never from the
input. The same middleware lets the first person in, then only invited emails, and keeps `/api/internal/` for
what Apigami starts itself: a cron, a task, a subscription.

### Events in, tasks out, one function that writes

`src/server/messages.ts`. An event is a notice: the receiving action checks where it comes from and queues a
task for its person; the task reads the mail again and writes it through `storeMailMessage`. Every step can
run twice.

### A history read in bounded pieces

`internal.queue_history` and `internal.sync_history` in `src/server/messages.ts`. A cron queues one task per
mailbox and 10 addresses from a column that says what is left; a task reads one page, then hands the next one
back with `X-Apigami-Continue`, or waits with a 503.

### Calling a sub-app

`src/server/mail-app.ts`. A plain `fetch` at the sub-app's address, a zod schema of the fields read, and one
place that turns a busy or failing sub-app into a 503 with `Retry-After`.

### A sub-app's page framed inside the app

`src/client/connectors/ConnectorsPage.tsx` and the `connectors` page of `manifest.json`. The hub's home is
aliased at `/connectors`, and a page of the CRM frames that alias, with a link beside it for the browsers that
keep no session in a frame.

### A side panel that reads the open tab

`src/server/gmail.ts` and `src/client/gmail/GmailPanel.tsx`. The page passes the tab's id and address, the
action reads the correspondents of the open conversation through the person's browser.

### An MCP server

`manifest.json`: an operation marked `"x-apigami": { "is_mcp_tool": true }` is a tool, and `is_mcp_exposed` on
a sub-app adds its tools to the same server. An answer over 64 KiB is refused, so a list answers no long text:
`contact.list` leaves the notes to `contact.get`, `contact.list_messages` answers the first 500 characters of
a mail, `search.query` a snippet, and `message.get` the whole text of one mail, cut to fit in bytes. No tool
of the CRM sends a mail: the hub's own tools do.

### A form saved field by field

`src/client/contacts/ContactForm.tsx`. No "Save" button on an existing contact: one field is sent when the
person leaves it, and what they typed meanwhile survives the refresh that follows.

### A list the server sorts, filters and paginates

`contact.list` in `src/server/contacts.ts`, `src/client/contacts/ContactsPage.tsx`. Sort and filters live in
the address, the cursor in `useInfiniteQuery`, and a cursor only holds for the sort and filters it was
answered under.

### Search without triggers

`src/server/search.ts` and `searchBodyOf` in `src/server/contacts.ts`. Each write function writes its FTS5 row
in the same batch, and typed text is quoted before it reaches `MATCH`.

### Deletion with undo, and a purge

`contact.delete`, `contact.restore` and `internal.purge` in `src/server/contacts.ts`. A deleted contact keeps
its addresses for 30 days, so re-creating one of them restores it.

### Tests without the platform

`src/server/testing.ts`. The real migrations on an in-memory SQLite, `callAction` for a route, and
`createFakeOutside()` for everything behind `fetch`: Apigami, the sub-app, the queues, the browser.

## Add a field to the contact

1. `migrations/000N_<what>.sql`, a new file: `alter table contacts add column …`. Never edit an applied file.
2. `src/shared/contacts.ts`: the field in `contactFieldsSchema` (what a person edits) and `contactSchema`
   (what is answered), and its value on a new contact in `NEW_CONTACT_FIELDS`. A long text is also left out
   of `contactSummarySchema`, what the list answers.
3. `src/server/contacts.ts`: `CONTACT_COLUMNS`, the `insert` of `contact.create`, the `update` of
   `contact.update`, a case in `contacts.test.ts`. Searchable: `searchBodyOf`. Filterable: one line of
   `CONTACT_FILTERS` and a value in `contactFilterValuesOf`. Sortable: `CONTACT_SORT_KEYS`, `SORT_EXPRESSIONS`.
4. `manifest.json`: the `Contact` and `ContactSummary` components and the request bodies of `contact.create` and `contact.update`,
   described for an AI. `npm test` names what is missing.
5. `src/client/contacts/ContactForm.tsx`: one `FormField`; a column in `ContactsPage.tsx`.

## Add an action

1. Its input and output schemas in `src/shared/<object>.ts`, and one line in `src/shared/actions.ts`.
2. Its route in `src/server/<object>.ts`: `const input = await inputOf(c, 'thing.verb')`, then
   `return c.json({ … } satisfies ActionOutput<'thing.verb'>)`. Refuse with `throw new ActionError(404, '…')`.
3. Its operation in `manifest.json`, at `/api/thing/verb`, with `operationId: "thing.verb"`.
4. From a page: `useQuery(actionQuery('thing.verb', input))` to read, `useMutation({ mutationFn: (input) =>
   api('thing.verb', input) })` to write. No invalidation to add.
5. A test beside the route, with `callAction`.

An MCP tool is the same action, a `POST` at a literal path, with `"x-apigami": { "is_mcp_tool": true }` (and
`is_read_only` when it changes nothing), its `summary` and `description` written for the person's AI: what it
does, when to call it rather than its neighbour (`search_query` or `contact_list`), what it answers.

## Add an object

Copy the contact, one layer at a time: a migration (an index on every foreign key), `src/shared/<objects>.ts`,
`src/server/<objects>.ts` mounted in `src/server.ts`, its tests, its operations in `manifest.json`, its pages
under `src/client/<objects>/`, a `Route` in `App.tsx` and a link in `Layout.tsx`. A top-level path such as
`/team` is also declared under `pages` in the manifest.

- The three guarded insertions of `contact.create` exist for the unique address alone. An object without a
  unique key is one `insert … returning id` and its search row, in one batch.
- Searched, it gets its own FTS5 table kept by its write functions, as `messages_search` is; `search.query`
  runs one more statement and answers one more list, which the palette shows as one more group.

## Another language

There is no translation layer: every text is an English literal where it is used. What a person reads is in
the components of `src/client/` (`Layout.tsx` and the folders `contacts/`, `messages/`, `gmail/`, `search/`,
`team/`, `connectors/`), in `src/shared/contacts.ts` (`CONTACT_STATUS_LABELS`, the two messages of the name)
and in the sentences of `new ActionError(…)` under `src/server/`, which the pages show as they are. The
quickest way is to rewrite those literals in place, one folder at a time, together with the tests that pin
them (`getByText`, `getByRole` in `src/client/**/*.test.tsx`, a few messages in `src/server/*.test.ts`), then
`lang` in `index.html`, the `'en'` of `Intl.ListFormat` in `ContactMessages.tsx` and the page titles of
`manifest.json`. Dates already follow the browser. Leave `src/client/components/ui/` and the operation
descriptions of `manifest.json`, read by an AI, as they are.

## Without the Gmail panel

The panel is why the app declares the site `mail.google.com`. Without it the app asks for no site, so nobody
authorizes one and a page previews at once. The mails stay on the contact's sheet. In this order, each line
names what to delete:

1. Files: `src/shared/gmail.ts`, `src/server/gmail.ts`, `src/server/gmail.test.ts`, the folder
   `src/client/gmail/`.
2. `src/shared/actions.ts`: the import of `./gmail` and the line of `gmail.list_correspondents`.
3. `src/server.ts`: the import and the `app.route` of `gmailRoutes`.
4. `src/client/App.tsx`: the import of `GmailPanel`, its `Route` at `/gmail` and the comment above it.
5. `src/server/testing.ts`, in `createFakeOutside`: the fields `gmailTabHtml`, `gmailTabs` and `tabReads` with
   their two comments, and the two `if` on `/call` (`tabs.list`, `tabs.read`).
6. `manifest.json`, under `x-apigami`: the key `domains`, and the page `gmail`, the last of `pages`. Under
   `paths`: `/api/gmail/list_correspondents`.
7. `src/manifest.test.ts`: the import of `GMAIL_DOMAIN`, and the last four lines of the last test, from the
   comment "A side panel only shows on a site" to the `expect` on `apigami.domains`.

`npm run build && npm test` then pass, 133 tests in 10 files. This file still describes the panel: cut what
`grep -rnw Gmail README.md src` still finds, here and in three comments.

## Without the mails

For a shared list alone: the mails, the Gmail panel and the Connectors page come out in one pass, in this
order. Each line names what to delete unless it says otherwise.

1. Files: `migrations/0002_mailboxes_and_messages.sql` (already applied by a trial? keep it, its tables stay
   empty); in `src/shared/`, `events.ts`, `gmail.ts`, `mailboxes.ts`, `messages.ts`; in `src/server/`,
   `mail-app.ts`, then `gmail`, `mailboxes` and `messages`, each `.ts` and `.test.ts`; in `src/client/`, the
   folders `connectors/`, `gmail/`, `messages/`.
2. `src/shared/actions.ts`: the imports of `gmail`, `mailboxes`, `messages` and every action that reads them,
   `mailbox.list` to `gmail.list_correspondents` and `internal.receive_connection_event` to
   `internal.sync_history`. `internal.purge` stays.
3. `src/shared/search.ts`: `messages` in `searchQueryOutputSchema`. `src/shared/contacts.ts`:
   `purged_message_count` in `purgeOutputSchema`.
4. `src/server.ts`: the import and the `app.route` of `gmailRoutes`, `mailboxRoutes`, `messageRoutes`.
5. `src/server/contacts.ts`: the import of `unlinkedMessageDeletionsOf`; in `internal.purge`, its line of the
   batch, `purgedMessages` (the destructuring becomes `[, purgedContacts]`) and `purged_message_count`; in `contact.update`, the last statement on
   `contact_emails` becomes `insert or replace into contact_emails (email, contact_id) select value, ?1 from
   json_each(?2) order by key`.
6. `src/server/search.ts`: `MessageSearchRow`, the statement on `messages_search`, `messages` in both answers.
7. `src/server/testing.ts`: everything from `type FakeTask` down.
8. Tests: in `search.test.ts`, the two tests that call `createFakeOutside`, and the three imports they alone
   used, `createFakeOutside`, `cronCaller` and `runWaitingTasks`; in `contacts.test.ts`, `purged_message_count: 0`; in `ContactForm.test.tsx`, the two mail actions of
   the stub and the second half of the focus test, from its `cleanup()`.
9. `src/client/App.tsx`: the imports and routes of `ConnectorsPage` and `GmailPanel`. `Layout.tsx`:
   `isOnConnectors`, the `mailbox.list` query with its two imports, the Connectors link.
   `contacts/ContactSheet.tsx`: `ContactMessages`, its import and its `div`; `hash` and `initialFocus`.
   `search/SearchPalette.tsx`: `FoundMessage` (`FoundItem` is then `FoundContact` alone), the `Emails` group, the
   message side of the two `'message_id' in foundItem` tests, keeping the contact side,
   the import of `formatInstant`, and "and emails", "or email" in its four texts.
10. `manifest.json`, under `x-apigami`: the keys `domains`, `subapps` and `subscriptions`, the pages `connectors`
    and `gmail`, the cron `queue-history`. Under `paths`: the last eleven, `/api/mailbox/list` to
    `/api/internal/sync_history`; `messages` in the answer of `search.query`, `purged_message_count` in that of
    `internal.purge`, each also in its `required`. Under `components`: `Message` and `Mailbox`. Then reword what
    still speaks of emails exchanged: the descriptions of `info`, `contact.list`, `contact.get`, `search.query`
    and `internal.purge`, the summary and the `limit` of `search.query`, and the answers of both. None may still
    name `contact_list_messages` or `message_get`.
11. `src/manifest.test.ts`: the imports of `CONNECTORS_ALIAS_PATH` and `GMAIL_DOMAIN`; `contact.list_messages`
    and `message.get` in the list of tools; `...apigami.subscriptions`; in the last test, everything after the
    `for` loop.

`npm run build && npm test` then pass, 73 tests in 7 files. What is left: contacts, the team, the search
and an MCP server of six tools. This file still describes the mails: cut what names them, as
in the comments and test titles `grep -rniE 'mails?\b|subscription|createFakeOutside' src` still finds.

## How the mails come in

Two sub-apps: the Connectors hub (mandatory, its home aliased at `/connectors` and framed at
`/settings/connectors`) and Mails et agenda (optional: a person accepts it by attaching a mailbox there).
`storeMailMessage` is the one function that writes a mail.

```
a member opens the CRM, or a connection.* event ─▶ member_mailboxes, the newest state winning
message.* event ─▶ a task for its person ─▶ internal.sync_message reads the mail again ─▶ storeMailMessage
every 5 min ─▶ internal.queue_history ─▶ a task per mailbox and 10 addresses ─▶ internal.sync_history:
               one page a run, then X-Apigami-Continue, or 503 while the mailbox is still being indexed
every day   ─▶ internal.purge: the contacts deleted 30 days ago, then the mails nothing links any more
```

- `messages` holds a mail once, by its `Message-ID` header; `message_copies` says which mailboxes hold it,
  `message_addresses` who wrote and received it. A contact's exchanges are the mails naming one of its
  addresses: no link table. An address of the team (`people`, an active row of `member_mailboxes`) never
  makes a mail kept: `contact.list_messages` answers `contact_emails`, each address with its `history`, so
  the panel says why it is empty.
- A null `history_queued_at` marks what needs history: a new row of `contact_emails`, a mailbox new or active
  again, the address of a mailbox that stops being active. The cron queues, then marks. A deleted contact
  keeps its addresses: restoring it needs nothing.
- Every step but a sending can run twice: a task id replaces the task still waiting, `storeMailMessage`
  inserts or ignores. A reply carries the page's idempotency key, which not every mailbox honours.

## Plug another connector

Another mail provider needs nothing: Mails et agenda covers them. For another kind of exchange (calls, SMS):

1. Declare its application in `x-apigami.subapps` (`catalog_read` gives its contract), optional when not
   everyone needs it, and its event types in `subscriptions`.
2. One file like `mail-app.ts`: its address, its calls, a zod schema of the fields read, its queues.
3. A receiving action that checks `event.app_id`, then queues a task for `event.user_ref`; the task reads the
   object again and writes it through one store function. Its history: a cron and a `history_queued_at`.
4. What it brings is an object of its own (see above), never a column of `messages`.

## Pitfalls

One each: the trap, then the rule. A name in brackets is a page of the Apigami docs.

**Platform**

- A trial writes to the production database, and a migration tried is a migration applied: fix it with a
  following file, additive only. (`app-database`)
- Apigami installs the packages itself and refuses a version published in the last 3 days: keep ranges wide.
- A build runs only `npm run build`, which type-checks `manifest.json` too (`manifest.test.ts` imports it):
  set a key to `false` rather than remove it. `npm test` is yours to run.
- Everything `src/server/` imports is in `dependencies`; nothing under `src/server/` is imported by a page.
- No `VITE_*` variable and no `.env`: a built version is never rebuilt for another environment. (`app-server`)
- Every action lives under `/api/`, and no page route starts with it. Elsewhere an unknown path answers
  `index.html` with 200: `Unexpected token '<'` means a wrong action path.
- A page calls with `apigami.call` through `api()`, never `fetch('/api/…')`, which carries no session in the
  side panel. (`app-page-sessions`)
- Who calls is read from `GET /v1/me` under `X-Apigami-Run`, never from the input or a header.
- An action under `/api/internal/` refuses what comes through the app's address, where a page has the same
  `caller_app_id`: a cron and a task carry no `x-apigami-credential`. `identifyCaller` holds that guard.
- A cron is paused on the version being tried: `app_run` with `trigger` is the only run you will watch.
- `me.get` and the team gate need the `identity` permission: without it `GET /v1/me` answers no email.
- A new app is `private`: only members of your Apigami group connect. To invite outside it, make it
  `unlisted` (`app_settings`); an unverified app stops at 10 connected people.

**Sub-apps, events and queues**

- A sub-app is called by a plain `fetch` at its address with no header of ours: Apigami adds the person the
  request serves. In a trial of a version never deployed it answers 401: deploy first. (`app-dependencies`)
- A sub-app always runs its production: its contract is what `catalog_read` answers, not its sources.
- An optional sub-app answers 403 until the person accepts it on the hub's page: `mailbox.list` then answers
  none. A task that answers 4xx is abandoned at once, never retried.
- A subscription's run need not serve the person of the event: read them from `user_ref` in its body, and
  call the sub-app from a task queued for them.
- An event is a notice, never the data, heard from every application under yours: check `app_id`, then the
  shape of `data`, and answer 200 to what you ignore. Repeated 4xx disable the subscription.
- A person's run queues tasks for that person only: a cron queues for the others, from a column that says
  what is left. No `APIGAMI_KEY` in an action a person calls.
- Queues are not in the manifest: `addTasks` creates one at the first `unknown queue`, whole settings required.
- A task does one bounded piece of work and hands the rest back: `X-Apigami-Continue` with the next payload
  (8 KB at most), or 503 with `Retry-After` to wait without a failure counted. (`app-server`)
- A task that answers 5xx is retried 4 times then abandoned, and nothing queues a history again: a sub-app
  busy (429) or down (5xx) is answered 503 with `Retry-After`, by `requestMailApp` for every caller.
- Mark work as queued after queueing it, and by the list that was read, never by `where … is null`.
- `contact.update` keeps `history_queued_at` of the addresses that stay (`insert or replace`): deleting them
  first would read the whole history again at every change.
- `retry_delivery` refuses a delivery that succeeded: to run a step twice, add its task again by hand.
- An alias page is answered by Apigami: the server never receives `/connectors`, no tool previews it, and
  only a mandatory sub-app can be aliased. (`app-pages`)
- To show a sub-app's page inside yours: alias it, then `<iframe src="/connectors">` in a page of your own
  (`ConnectorsPage.tsx`, at `/settings/connectors`), never the sub-app's address. The sub-app must list
  `"apigami"` in its own `x-apigami.embeddable_on`, or the frame is refused. Firefox and Safari before 26.2
  keep no session in a frame: keep the "Open in a tab" link to the alias beside it. (`app-page-sessions`)
- The hub is `public`: any group can declare it as a sub-app.

**Mails**

- The `Message-ID` header only comes with `fields=include_headers`, and header names vary in case: compare
  them lowercased. A mailbox's own message and thread ids differ for the same mail.
- The key of a sending is the `Idempotency-Key` header, which only some mailboxes honour: nothing sends again
  by itself, and `message.reply` answers 200 once the mail has left, whatever fails after.
- The answer of a sending has no header: read the mail again for its `Message-ID`.
- `body` is HTML or plain text, unsaid: plain text quotes `Ana <ana@contoso.com>`, so only a closing tag or
  a `<br>` makes it HTML.
- A mail's whole text and its HTML are only answered by `message.get`, the HTML under `include_html` for a
  sandboxed frame. `textOfHtml` drops tags by pattern, safe only because that text is never rendered as HTML.
- The address of a member, given to a contact, names every mail of that member's mailbox: `IS_OUTSIDE_THE_TEAM`
  keeps it out of what is stored, queued and kept by the purge. Any new way in goes through `storeMailMessage`.
  A detached mailbox is read no more: its address is outside the team again, and its history is queued.
- Removing a person erases their mailboxes and copies by cascade; the mails nobody else holds go at the next
  purge, with those of an address removed from its contact: until then they still show.

**Gmail panel**

- `apigami.state.tab_id` is null in `app_page_preview` and before Apigami 0.17.6: the page also passes
  `apigami.state.url`, and the action finds the tab with `tabs.list`, never "the first tab of the domain".
- Gmail writes `span[email]` in the rows of its list of mails too: a conversation's are inside
  `[role="listitem"]`. That is Gmail's markup, not a contract: when the panel stays empty, read the tab with
  `page_read` and fix `CORRESPONDENT_SELECTOR`.
- A browser operation that fails answers the code 502 and the text `error code: 502`, not JSON, a selector
  that matches nothing included: read with a selector that always matches (`title`), never parse a refusal.
- `tabs.read` answers 4,000 characters unless `maxChars` says more, and cuts mid-tag: read whole tags only.
  Tried with `app_run`, it needs `extension_id`.

**Build and components**

- shadcn's install page asks for `baseUrl` in `tsconfig.json`: TypeScript 7 then refuses the build. The `@/`
  alias is `paths` alone, read by Vite through `resolve.tsconfigPaths`.
- One `tsconfig.json`: the server's build reads the root file only, never its `references`.
- Add a component with `npx shadcn@latest add <name>`; never run `init` again, do not keep the `shadcn` package.
- Base UI, not Radix: `render={<Button />}`, never `asChild`. A link that looks like a button is
  `<Link className={buttonVariants()}>`.
- A dialog focuses its first field when it opens, which scrolls its content back up: the sheet opened on a
  mail (`#message-<id>`) passes `initialFocus={false}`.
- Import the router from `react-router`: `react-router-dom` beside it is a second router, failing at run time.
- `lucide-react` has no brand icons; a missing icon breaks `tsc`.

**Forms (react-hook-form)**

- An existing contact has no "Save" button: `saveField` sends one field alone, from the form's `onBlur`, from
  the change of a list, a date or a removed address, and when the form unmounts, since closing the sheet
  fires no blur. Creation keeps its button.
- A field stays dirty until the server answers, then `resetField(name, { defaultValue: saved })`, skipped
  when the person typed meanwhile: a dirty field is what `keepDirtyValues` protects from a refresh.
- `saveField` runs from several places for one gesture: remember the value last tried per field.
- A refusal of the server is `setError(name)`; `resetOptions` needs `keepErrors`, or the next refresh erases it.
- `register`'s `onChange` option runs before the field is marked dirty: an input saved as it changes is a
  `Controller`, calling `field.onChange` then `saveChangedFields()`.
- One mutation per field and no `<fieldset disabled>`: the person keeps typing while a save is on its way.
- Key the form by the id of what it edits, or the text typed on one contact is saved on the next one opened.
- Read `getFieldState(name).isDirty`, never the form's `isDirty`, and compare lists by their JSON.
- Mount the form once its data is loaded: a Base UI `Select` first rendered without its value stays empty.
- An emptied input holds `''`, which the shared schema turns into `null`; its messages show under the field.

**Client state**

- Every filter change goes in one `setSearchParams`: two calls in the same turn do not compose.
- The address holds text: convert a numeric filter with `Number` before the schema reads it.
- The server sorts, filters and paginates; the page never sorts or filters the rows it has loaded.
- A cursor only holds for the sort and filters it was answered under: it lives in `useInfiniteQuery`.
- No `onSuccess` invalidation and no retry of your own: both are in `query-client.ts`. A write is never retried.
- The palette keeps `filter={null}`: Base UI's own filter would hide "Hélène" from someone typing "helene".

**Database**

- Instants are `new Date().toISOString()` and canonical forms (`emailSchema`, `nameSortOf`) are computed in
  TypeScript, never in SQL: SQLite folds ASCII only and would sort Émile after Zoé.
- A statement is a literal string with `?1 ?2`. A list is one parameter, `JSON.stringify(ids)`, read by
  `json_each(?1)`. Count what a write changed from `returning id`, never from a change counter.
- Statements that hold together go in one `batch`; chaining `last_insert_rowid()`, insert the child rows last.
- The unique index on an address is never partial on `deleted_at`: a re-creation restores the deleted contact.
- No `check` on a list that will grow; an index on every cascading foreign key.
- Sorting by a nullable column needs a value on every row for the cursor: `ifnull(follow_up_on, '')`.

**Search**

- Typed text never reaches `MATCH` as it is: `matchExpressionOf` quotes and stars each word, and answers null
  when nothing is left, which `MATCH` would refuse.
- No trigger keeps `contacts_search` nor `messages_search`: every function that writes a contact or a mail
  writes its row in the same batch. A write that goes around them (`app_query`) leaves the index wrong.
- The index still holds deleted contacts until the purge: every search joins `contacts` on `deleted_at is null`.
- An FTS5 table cannot be altered: a new searchable field goes in `searchBodyOf`, its existing values appended
  by a migration.
- The snippet is plain text with two marker characters, rendered as React elements, never as HTML.

## Left out on purpose

Not built: a list of deleted contacts ("Undo" lasts the 10 seconds of its toast, then re-creating the address
restores the contact), roles, a retry of a failed save. For the mails:
attachments, drafts, signatures, a tool that sends, the calendar, following
a mail deleted or moved in its mailbox.

## License

MIT, see [LICENSE](LICENSE).
