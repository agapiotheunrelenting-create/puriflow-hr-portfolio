-- Water XP rewards (shared/rewards.ts): one row each time a learner's XP crosses a reward's threshold. A manager
-- approves or declines it in HR, then marks it given. Nothing is given automatically.
create table if not exists reward_claims (
  id bigserial primary key,
  learner_id int not null references learners(id),
  reward text not null,            -- coffee | mystery | day-off | bonus
  n int not null,                  -- the nth time this learner earned it
  xp_at int not null,              -- the threshold crossed
  earned_at timestamptz not null,  -- when the XP crossed it
  state text not null default 'earned' check (state in ('earned', 'approved', 'declined', 'given')),
  decided_by text,
  decided_at timestamptz,
  note text,
  given_by text,
  given_at timestamptz,
  unique (learner_id, reward, n)
);
create index if not exists reward_claims_state on reward_claims (state, earned_at);
