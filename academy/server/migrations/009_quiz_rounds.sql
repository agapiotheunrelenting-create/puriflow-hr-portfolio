-- Aqua Quiz Arena: each round's questions (drawn on the server from the lessons' marked questions) and the first
-- answer to each, so the score comes from here, not from the phone.
create table if not exists quiz_rounds (
  id bigserial primary key,
  learner_id int not null references learners(id),
  stage int not null,
  items jsonb not null,                 -- [{lesson, version, q, order: [original option index, ...]}]
  answers jsonb not null default '{}',  -- question index → was it right
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists quiz_rounds_learner on quiz_rounds (learner_id, stage);
