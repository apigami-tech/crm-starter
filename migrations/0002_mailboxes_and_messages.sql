-- The mailboxes the members attached in Mails et agenda, one row per person and mailbox. Written from that
-- app's connection list and its connection.* events; the most recent connection_updated_at wins.
create table member_mailboxes (
  -- Mails et agenda's id of the connection, con_….
  connection_id text primary key,
  person_id integer not null references people (id) on delete cascade,
  -- What the mail routes take in their path. Two people who attach the same mailbox share it.
  grant_id text not null,
  -- Trimmed and lowercased by emailSchema, like every address of this database.
  email text not null,
  -- One of MAILBOX_STATUSES. A revoked mailbox keeps its row, so that the mails it brought stay.
  status text not null,
  connection_updated_at text not null,
  -- Null until the schedule has queued the history of this mailbox with every address of the contacts.
  history_queued_at text
);

-- Without it, removing a person would scan every mailbox for the cascade.
create index member_mailboxes_by_person_id on member_mailboxes (person_id);

-- Null until the schedule has queued the history of this address in every mailbox already queued: an address
-- added to a contact, by any of the functions that write one, needs nothing else to bring its past mails.
alter table contact_emails add column history_queued_at text;

-- A mail exchanged with at least one address of a contact, stored once for the whole team however many
-- members hold it. A mail that touches no address of contact_emails is never written.
create table messages (
  id integer primary key,
  -- The Message-ID header (RFC 5322), the same in every mailbox that holds the mail. A mail without one
  -- takes 'mailbox:<grant_id>:<the mailbox's own id>' and is then never shared between two mailboxes.
  message_key text not null unique,
  -- The first Message-ID of References, else In-Reply-To, else message_key: the same for every mail of a
  -- conversation in every mailbox, which the mailboxes' own thread ids are not.
  thread_key text not null,
  subject text not null,
  sent_at text not null,
  -- Plain text, cut at MESSAGE_TEXT_MAX_LENGTH: what is searched, answered to an AI and shown without HTML.
  body_text text not null,
  -- The HTML as received, only ever shown in a sandboxed frame; null for a mail without HTML or with more
  -- than MESSAGE_HTML_MAX_LENGTH of it.
  body_html text,
  created_at text not null
);

-- The mails of a conversation, in order.
create index messages_by_thread_key on messages (thread_key, sent_at);

-- Who wrote and who received a mail. A contact's exchanges are the mails with one of its addresses here:
-- adding an address to a contact shows the mails already stored, with no row to rewrite.
create table message_addresses (
  message_id integer not null references messages (id) on delete cascade,
  -- One of 'from', 'to', 'cc', 'bcc'.
  role text not null,
  email text not null,
  name text,
  primary key (message_id, role, email)
) without rowid;

-- From an address to its mails: the exchanges of a contact, and the purge of the mails no contact holds.
create index message_addresses_by_email on message_addresses (email, message_id);

-- The copy of a mail in one member's mailbox: what a reply is sent from, and what tells whether anyone on
-- the team still holds the mail. Removing a person erases their mailboxes, and with them their copies.
create table message_copies (
  message_id integer not null references messages (id) on delete cascade,
  connection_id text not null references member_mailboxes (connection_id) on delete cascade,
  -- The mail's id in that mailbox, which a reply names to stay in the conversation.
  mailbox_message_id text not null,
  primary key (message_id, connection_id)
) without rowid;

-- Without it, erasing a mailbox would scan every copy for the cascade.
create index message_copies_by_connection_id on message_copies (connection_id);

-- The search index of the mails, kept like contacts_search: rowid is the message's id, title its subject,
-- body its plain text. No trigger: the function that stores a mail writes its row in the same batch.
create virtual table messages_search using fts5 (
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
