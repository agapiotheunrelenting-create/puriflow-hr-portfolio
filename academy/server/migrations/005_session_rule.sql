-- The Puriflow Ops sign-in rule (the owner, 12 Oct 2026): a session nobody has used for the idle time is refused,
-- whatever its cookie says. The cookies now end with the browser, and a session lasts 12 hours at most.
alter table sessions add column if not exists last_seen_at timestamptz not null default now();
-- The owner's review: the page opened by HR's link takes its session once; a refresh or a new tab can't take it again.
alter table reviewer_sessions add column if not exists last_seen_at timestamptz not null default now();
alter table reviewer_sessions add column if not exists claimed_at timestamptz;
