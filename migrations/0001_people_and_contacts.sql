-- The team, and its guest list: an invited person has a row before they ever open the CRM. The server
-- refuses every caller whose email is not here, and a contact's owner points here.
create table people (
  id integer primary key,
  -- Trimmed and lowercased by emailSchema (src/shared/email.ts) before it is written or compared.
  email text not null unique,
  name text,
  -- The person as Apigami names them, null until they first open the CRM.
  user_ref text,
  created_at text not null
);

-- Instants are ISO 8601 UTC text written by the server (toISOString), so that text order is time order.
create table contacts (
  id integer primary key,
  name text not null,
  -- The name lowercased and stripped of its accents by the server, the key of the sort by name:
  -- SQLite folds ASCII letters only, and would list Émile after Zoé.
  name_sort text not null,
  phone text,
  notes text,
  -- One of CONTACT_STATUSES. No check constraint: the list lives in the code and grows without a migration.
  status text not null,
  owner_person_id integer references people (id) on delete set null,
  -- A date with no time of day, YYYY-MM-DD.
  follow_up_on text,
  created_at text not null,
  updated_at text not null,
  -- Set by a deletion, emptied by a restoration; the daily purge erases the row 30 days later.
  deleted_at text
);

-- The default sort of the list, read in index order, and its cursor.
create index contacts_by_created_at on contacts (created_at, id);
-- Without it, removing a person would scan every contact to empty owner_person_id.
create index contacts_by_owner_person_id on contacts (owner_person_id);

-- One contact per address, deleted contacts included: the primary key is the unique index, never a
-- partial one, so that creating a contact with the address of a deleted one finds it and restores it.
create table contact_emails (
  email text primary key,
  contact_id integer not null references contacts (id) on delete cascade
);

-- Without it, erasing a contact would scan every address for the cascade.
create index contact_emails_by_contact_id on contact_emails (contact_id);

-- The search index of the contacts: rowid is the contact's id, title its name, body its addresses, phone
-- and notes. No trigger keeps it: the functions that write a contact rewrite its row in the same batch.
-- It still holds deleted contacts until the purge, so every search joins contacts on deleted_at is null.
create virtual table contacts_search using fts5 (
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
