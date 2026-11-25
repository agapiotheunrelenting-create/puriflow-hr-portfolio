-- 033: a test stays in one window on one device, HR can watch it live and send a short notice, and warnings are
-- counted fairly (the owner, 19 Oct 2026).
alter table attempts add column if not exists device_hash text;                 -- the browser the test was started in
alter table attempts add column if not exists device_allowed_until timestamptz; -- HR let the test move to another device
alter table attempts add column if not exists token_issued_at timestamptz;
alter table attempts add column if not exists token_seen_at timestamptz;        -- last request from the window holding the test
alter table attempts add column if not exists blocked_count int not null default 0; -- second windows and devices turned away
alter table attempts add column if not exists block_pending_at timestamptz;     -- a second window, until the first shows it's still open
alter table attempts add column if not exists last_strike_kind text;
alter table attempts add column if not exists live jsonb;                       -- the question on screen, in the test or away, full screen
alter table attempts add column if not exists watched_until timestamptz;
alter table attempts add column if not exists integrity_check jsonb;            -- text written into an answer without typing: HR decides

-- each event from the page carries its own id, so one sent twice (a lost reply) is recorded and counted once
alter table attempt_events add column if not exists client_id text;
create unique index if not exists attempt_events_client on attempt_events (attempt_id, client_id) where client_id is not null;

create table if not exists attempt_messages (
  id serial primary key,
  attempt_id int not null references attempts (id) on delete cascade,
  text text not null,
  created_by int references users (id) on delete set null,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index if not exists attempt_messages_attempt on attempt_messages (attempt_id);
