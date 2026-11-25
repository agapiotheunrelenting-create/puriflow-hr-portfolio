-- The case games (RO Matchmaker and the others on the same engine): each play of a stage, so the server knows every
-- decision's first answer. Stars and Water XP come from these, never from what the phone says.
create table if not exists case_attempts (
  id bigserial primary key,
  learner_id int not null references learners(id),
  game text not null,
  stage int not null,
  stage_version int not null,
  firsts jsonb not null default '{}',   -- step → was the first answer right
  tries jsonb not null default '{}',    -- step → how many answers were given
  solved int[] not null default '{}',   -- steps answered right
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists case_attempts_learner on case_attempts (learner_id, game, stage);
