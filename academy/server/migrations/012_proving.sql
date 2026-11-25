-- Proving Ground (learning design §3): a learner asks for sign-off on a real task; a manager watches it done at work
-- and signs it off in HR, point by point. A sign-off completes the task; "not yet" keeps the manager's reasons. Every
-- request and decision is kept.
create table if not exists proving_signoffs (
  id bigserial primary key,
  learner_id int not null references learners(id),
  lesson_id text not null,
  version int not null,              -- the task version the learner asked on, and the one judged
  state text not null default 'requested' check (state in ('requested', 'signed_off', 'not_yet', 'withdrawn')),
  requested_at timestamptz not null default now(),
  checked jsonb,                     -- [{ "point": "...", "seen": true }] as the manager ticked them
  decided_by text,
  decided_at timestamptz,
  note text
);
create unique index if not exists proving_one_open on proving_signoffs (learner_id, lesson_id) where state = 'requested';
create index if not exists proving_state on proving_signoffs (state, requested_at);
