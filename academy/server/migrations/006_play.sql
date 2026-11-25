-- Water XP, Daily 3 and the Arcade (learning design §3–4; package 03 §5). XP is for fun only: it never counts toward
-- competence or a formal result, and rewards are never given automatically.

-- Every XP award, once (the idempotency key), never changed or deleted. A mistake is put right with a 'correction'.
create table xp_events (
  id bigserial primary key,
  learner_id int not null references learners(id),
  kind text not null check (kind in ('lesson', 'daily', 'streak', 'arcade', 'correction')),
  ref text not null,
  amount int not null check (amount <> 0 and (amount > 0 or kind = 'correction') and abs(amount) <= 1000),
  idem_key text not null unique,
  at timestamptz not null default now()
);
create index xp_events_learner on xp_events(learner_id, at);

create function xp_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'Water XP awards cannot be changed or deleted';
end $$;
create trigger xp_events_append_only before update or delete on xp_events
  for each row execute function xp_events_append_only();

-- Daily 3: each marked question a learner has met, in a box from 1 to 5. Right moves it up a box and further away;
-- wrong puts it back in box 1 for tomorrow. A question is known by its lesson and a hash of its wording.
create table review_cards (
  learner_id int not null references learners(id),
  lesson_id text not null,
  qkey text not null,
  box int not null default 1 check (box between 1 and 5),
  due date not null,
  seen int not null default 0,
  right_count int not null default 0,
  last_at timestamptz,
  primary key (learner_id, lesson_id, qkey)
);

-- The day's three questions, chosen once so they stay the same all day (South African date).
create table daily_sets (
  learner_id int not null references learners(id),
  day date not null,
  items jsonb not null,
  answers jsonb not null default '[]',
  completed_at timestamptz,
  primary key (learner_id, day)
);

-- The Arcade: a learner's best result on each stage. Clearing it again only improves the stars.
create table arcade_progress (
  learner_id int not null references learners(id),
  game text not null,
  stage int not null,
  stage_version int not null,
  stars int not null check (stars between 1 and 3),
  plays int not null default 1,
  first_cleared_at timestamptz not null default now(),
  last_cleared_at timestamptz not null default now(),
  primary key (learner_id, game, stage)
);
