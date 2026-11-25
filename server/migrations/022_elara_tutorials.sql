-- Elara's tutorials (master spec §32–35).
-- Each line she says in a tutorial or a short prompt, as audio: the owner's own recording, or her ElevenLabs voice
-- prepared from the line's words. text_hash is the words it was made from: a generated clip whose line has changed
-- is not played (it is prepared again); a recording is kept and marked out of date.
create table if not exists elara_clips (
  key text primary key,
  text_hash text not null,
  source text not null check (source in ('generated', 'recorded')),
  mime text not null,
  audio bytea not null,
  updated_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null
);

-- Where each person is in each tutorial, so a tutorial can be stopped and picked up later.
create table if not exists elara_tutorial_progress (
  user_id int not null references users(id) on delete cascade,
  tutorial_id text not null,
  step int not null default 0,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, tutorial_id)
);
