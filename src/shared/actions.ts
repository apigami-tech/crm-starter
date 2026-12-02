// Every action of the app, by its operationId: the schema of what it takes and of what it answers.
// An action is served at POST /api/<operationId with each "." turned into "/">. Adding one touches three
// places: its schemas here, its route under src/server/, its operation in manifest.json.
import type { z } from 'zod'
import * as contacts from './contacts'
import * as gmail from './gmail'
import * as mailboxes from './mailboxes'
import * as messages from './messages'
import * as people from './people'
import * as search from './search'

export const actions = {
  'me.get': { input: people.meGetInputSchema, output: people.meGetOutputSchema },
  'contact.list': { input: contacts.contactListInputSchema, output: contacts.contactListOutputSchema },
  'contact.list_ids': { input: contacts.contactListIdsInputSchema, output: contacts.contactListIdsOutputSchema },
  'contact.get': { input: contacts.contactGetInputSchema, output: contacts.contactGetOutputSchema },
  'contact.create': { input: contacts.contactCreateInputSchema, output: contacts.contactCreateOutputSchema },
  'contact.update': { input: contacts.contactUpdateInputSchema, output: contacts.contactUpdateOutputSchema },
  'contact.delete': { input: contacts.contactDeleteInputSchema, output: contacts.contactDeleteOutputSchema },
  'contact.restore': { input: contacts.contactRestoreInputSchema, output: contacts.contactRestoreOutputSchema },
  'search.query': { input: search.searchQueryInputSchema, output: search.searchQueryOutputSchema },
  'person.list': { input: people.personListInputSchema, output: people.personListOutputSchema },
  'person.invite': { input: people.personInviteInputSchema, output: people.personInviteOutputSchema },
  'person.remove': { input: people.personRemoveInputSchema, output: people.personRemoveOutputSchema },
  'mailbox.list': { input: mailboxes.mailboxListInputSchema, output: mailboxes.mailboxListOutputSchema },
  'contact.list_messages': { input: messages.contactListMessagesInputSchema, output: messages.contactListMessagesOutputSchema },
  'message.get': { input: messages.messageGetInputSchema, output: messages.messageGetOutputSchema },
  'message.reply': { input: messages.messageReplyInputSchema, output: messages.messageReplyOutputSchema },
  'message.send': { input: messages.messageSendInputSchema, output: messages.messageSendOutputSchema },
  'gmail.list_correspondents': { input: gmail.gmailListCorrespondentsInputSchema, output: gmail.gmailListCorrespondentsOutputSchema },
  'internal.purge': { input: contacts.purgeInputSchema, output: contacts.purgeOutputSchema },
  'internal.receive_connection_event': {
    input: mailboxes.receiveConnectionEventInputSchema,
    output: mailboxes.receiveConnectionEventOutputSchema,
  },
  'internal.receive_message_event': {
    input: messages.receiveMessageEventInputSchema,
    output: messages.receiveMessageEventOutputSchema,
  },
  'internal.queue_history': { input: messages.queueHistoryInputSchema, output: messages.queueHistoryOutputSchema },
  'internal.sync_message': { input: messages.syncMessageInputSchema, output: messages.syncMessageOutputSchema },
  'internal.sync_history': { input: messages.syncHistoryInputSchema, output: messages.syncHistoryOutputSchema },
} as const

export type ActionName = keyof typeof actions
/** What a caller sends: a field with a default may be left out. */
export type ActionInput<Name extends ActionName> = z.input<(typeof actions)[Name]['input']>
/** What the server reads once the input is validated: defaults applied, text trimmed. */
export type ValidatedActionInput<Name extends ActionName> = z.output<(typeof actions)[Name]['input']>
export type ActionOutput<Name extends ActionName> = z.output<(typeof actions)[Name]['output']>
