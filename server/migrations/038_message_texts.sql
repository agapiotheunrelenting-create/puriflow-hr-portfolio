-- Changed wording of the messages HR sends (the owner, 25 Oct 2026: "a section where I can just edit all the preloaded
-- and existing messages that are sent via email or WhatsApp"). One row per changed message; the defaults are in
-- shared/messages.ts, and removing a row puts the default back.
create table if not exists message_texts (
  id text primary key,
  subject text,
  body text not null,
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
