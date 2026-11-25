-- Puriflow Academy: learners, sign-in, audit, and the content model (versions and reviews) the lessons build on.

create table learners (
  id serial primary key,
  academy_number text not null unique check (academy_number ~ '^PA-[A-Z0-9]{8}$'),
  -- from HR over the signed link
  display_name text not null,
  track text not null,
  branch text,
  start_date date,
  status text not null default 'active' check (status in ('active', 'left')),
  claim_expires_at timestamptz,
  -- chosen by the employee at sign-up
  username text,
  username_lc text unique,
  pin_hash text,
  claimed_at timestamptz,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  reset_hash text,
  reset_expires_at timestamptz,
  avatar text,
  onboarding text check (onboarding in ('done', 'skipped')),
  onboarded_at timestamptz,
  last_active_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- signed up means all three are set together
  check ((username is null) = (pin_hash is null) and (username is null) = (claimed_at is null))
);

create table sessions (
  token_hash text primary key,
  learner_id int not null references learners(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  user_agent text
);
create index sessions_learner on sessions(learner_id);

-- Every request from HR carries a one-time nonce; kept long enough to refuse a replay inside the time window.
create table link_nonces (
  nonce text primary key,
  seen_at timestamptz not null default now()
);

create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('learner', 'manager_via_hr', 'system', 'ai_suggested', 'owner')),
  actor text,
  action text not null,
  target text,
  details jsonb,
  ip text
);
create index audit_log_target on audit_log(target);

create function audit_log_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'The Academy audit log cannot be changed or deleted';
end $$;
create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function audit_log_append_only();

-- ---- Content: every lesson is versioned; a version is frozen once approved -----------------------------------------

create table lesson_versions (
  id serial primary key,
  lesson_id text not null check (lesson_id ~ '^[a-z0-9][a-z0-9-]*$'),
  version int not null check (version > 0),
  content_hash text not null,
  tracks text[] not null,            -- track ids, or {all}
  milestone int not null check (milestone between 0 and 4),   -- 0 = onboarding and Water Foundations
  section text not null check (section in ('foundations', 'compass', 'admin-log', 'crisis-room', 'proving-ground')),
  sort int not null default 0,
  title text not null,
  minutes int not null default 5,
  objectives jsonb not null default '[]',
  sources jsonb not null default '[]',   -- [{ref, label}] with OWNER_CONFIRMED / LIVE_VERIFIED / ... labels
  body jsonb not null,                   -- the steps
  ops_refs jsonb not null default '[]',  -- Ops guide pages / tours and the Ops build they were checked against
  state text not null default 'draft' check (state in ('draft', 'in_review', 'approved', 'published', 'retired')),
  change_kind text check (change_kind in ('minor', 'material')),
  stale boolean not null default false,
  review_due date,
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by text,
  published_at timestamptz,
  retired_at timestamptz,
  unique (lesson_id, version)
);
-- one published version per lesson at a time
create unique index lesson_versions_one_published on lesson_versions(lesson_id) where state = 'published';

create function lesson_versions_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.state <> 'draft' then raise exception 'Only a draft lesson version can be deleted'; end if;
    return old;
  end if;
  if old.state in ('approved', 'published', 'retired') and (
       new.content_hash is distinct from old.content_hash or new.body is distinct from old.body
    or new.title is distinct from old.title or new.objectives is distinct from old.objectives
    or new.sources is distinct from old.sources or new.tracks is distinct from old.tracks
    or new.milestone is distinct from old.milestone or new.section is distinct from old.section) then
    raise exception 'An approved lesson version cannot be changed: make a new version';
  end if;
  if new.state is distinct from old.state and not (
       (old.state = 'draft' and new.state = 'in_review')
    or (old.state = 'in_review' and new.state in ('draft', 'approved'))
    or (old.state = 'approved' and new.state in ('published', 'retired'))
    or (old.state = 'published' and new.state = 'retired')) then
    raise exception 'A lesson version cannot go from % to %', old.state, new.state;
  end if;
  if new.state = 'approved' and old.state <> 'approved' and (new.approved_by is null or new.approved_at is null) then
    raise exception 'Approval needs the approver and the time';
  end if;
  return new;
end $$;
create trigger lesson_versions_guard before update or delete on lesson_versions
  for each row execute function lesson_versions_guard();

create table content_reviews (
  id serial primary key,
  lesson_version_id int not null references lesson_versions(id),
  reviewer text not null,
  area text not null check (area in ('owner', 'operations', 'finance', 'technical')),
  decision text not null check (decision in ('approved', 'changes')),
  notes text,
  at timestamptz not null default now()
);

-- ---- Progress: append-only events (an offline phone re-sending is harmless) and the derived state -----------------

create table progress_events (
  id bigserial primary key,
  learner_id int not null references learners(id),
  lesson_version_id int references lesson_versions(id),
  kind text not null check (kind in ('opened', 'step', 'answered', 'completed', 'onboarding')),
  step int,
  payload jsonb,
  idem_key text not null unique,
  at timestamptz not null default now()
);
create index progress_events_learner on progress_events(learner_id, at);

create function progress_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'Progress events cannot be changed or deleted';
end $$;
create trigger progress_events_append_only before update or delete on progress_events
  for each row execute function progress_events_append_only();

create table lesson_progress (
  learner_id int not null references learners(id),
  lesson_id text not null,
  version int not null,
  state text not null check (state in ('started', 'completed')),
  score int,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (learner_id, lesson_id)
);
