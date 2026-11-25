-- Team chat (the owner, 14 Oct 2026, as in Puriflow Ops): three conversations — Everyone, Hiring and Management —
-- and each login's own private notes.
create table if not exists chat_messages (
  id bigserial primary key,
  channel text not null check (channel in ('everyone', 'hiring', 'management')),
  user_id int not null references users(id),
  body text not null,
  -- "Ask the team about this candidate": the candidate the message is about. Their name is read from the candidate
  -- each time, so it goes when POPIA retention anonymises them.
  candidate_id int,
  removed_at timestamptz,
  removed_by int references users(id),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_channel on chat_messages (channel, id desc);

create table if not exists chat_reads (
  user_id int not null references users(id) on delete cascade,
  channel text not null,
  read_up_to bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, channel)
);

create table if not exists chat_notes (
  id serial primary key,
  user_id int not null references users(id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists chat_notes_user on chat_notes (user_id, updated_at desc);
