-- Puriflow Academy link (owner, 11 Oct 2026): each invited employee gets a random Academy number kept here.
-- The Academy itself holds the username, PIN and progress; HR keeps only the number, the track and the link state.
create table academy_learners (
  employee_id int primary key references employees(id) on delete cascade,
  academy_number text not null unique check (academy_number ~ '^PA-[A-Z0-9]{8}$'),
  track text not null,
  track_by_hand boolean not null default false,
  invited_at timestamptz not null default now(),
  invited_by int references users(id) on delete set null,
  claim_expires_at timestamptz,
  -- what the Academy last told us, so the roster shows even when the Academy can't be reached
  state text,
  synced_at timestamptz,
  sync_error text,
  previous_numbers text[] not null default '{}'
);
