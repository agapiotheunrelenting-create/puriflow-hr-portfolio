-- The Puriflow Ops sign-in rule (the owner, 12 Oct 2026): a session nobody has used for the idle time is refused,
-- whatever its cookie says. The cookie itself now ends with the browser, and a session lasts 12 hours at most.
alter table sessions add column if not exists last_seen_at timestamptz not null default now();
