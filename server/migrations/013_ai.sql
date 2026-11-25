-- 013: AI platform fixes. Cache reads and writes are counted apart (they are priced apart), every
-- failed call says why (so a declined or stopped answer is never shown as a broken key), Elara's
-- daily questions are counted in one row per person per day (reserved in one statement, so
-- parallel questions can't pass the limit), and CV reading remembers why it failed and when the
-- queue may try again by itself.

-- ---------------------------------------------------------------- ai_usage
alter table ai_usage add column if not exists cache_read_tokens int not null default 0;
alter table ai_usage add column if not exists cache_write_tokens int not null default 0;
-- auth, permission, model, billing, rate, network, timeout, api: the AI service or its set-up;
-- refused, cancelled, document: logged, but not a failure of the AI; anything else: the call failed
alter table ai_usage add column if not exists failure_kind text;

-- ---------------------------------------------------------------- Elara's daily limit
create table if not exists elara_daily_questions (
  user_id int not null references users(id) on delete cascade,
  day date not null,
  -- questions answered or being answered now (a question that fails gives its place back)
  used int not null default 0 check (used >= 0),
  primary key (user_id, day)
);

-- ---------------------------------------------------------------- documents: AI reading retries
-- why the last reading failed or was skipped: the ai_usage.failure_kind words, or ai_off /
-- switched_off for a CV that arrived while AI or automatic reading was off
alter table documents add column if not exists extract_error_kind text;
-- when the queue may try a failed reading again by itself (passing trouble at the AI service only)
alter table documents add column if not exists extract_retry_at timestamptz;
update documents set extract_error_kind = 'ai_off' where extract_status = 'off' and extract_error_kind is null and extract_error like 'AI was off%';
update documents set extract_error_kind = 'switched_off' where extract_status = 'off' and extract_error_kind is null;
