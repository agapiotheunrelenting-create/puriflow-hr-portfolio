-- 005: Elara, the HR assistant. Conversations belong to one person and last one day
-- (Africa/Johannesburg); only the person who started one can read it. Kept 30 days.
-- Voice use is counted in characters (what ElevenLabs bills) for the monthly cap.

create table elara_conversations (
  id serial primary key,
  user_id int not null references users(id) on delete cascade,
  day date not null,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index elara_conversations_user on elara_conversations(user_id, day, id desc);
create index elara_conversations_started on elara_conversations(started_at);

create table elara_messages (
  id bigserial primary key,
  conversation_id int not null references elara_conversations(id) on delete cascade,
  user_id int not null references users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  -- the look-ups Elara made for this answer (tool names), for the record and the panel
  tools jsonb not null default '[]',
  -- a question counts towards the daily limit once it has been answered
  ok boolean not null default true,
  at timestamptz not null default now()
);
create index elara_messages_conversation on elara_messages(conversation_id, id);
create index elara_messages_user_questions on elara_messages(user_id, at) where role = 'user';

create table elara_voice_usage (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id int references users(id) on delete set null,
  chars int not null check (chars >= 0)
);
create index elara_voice_usage_at on elara_voice_usage(at);
