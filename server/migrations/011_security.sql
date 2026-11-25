-- 011: protected details need a fresh password check (step-up unlock), failed sign-ins are
-- counted in a rolling window, and how long an unlock lasts is a setting.

-- Until when this session may see protected details (ID, tax, bank, address, protected
-- documents). Empty = locked. Cleared by "Lock now", logout and a password change.
alter table sessions add column if not exists sensitive_until timestamptz;

-- The last failed sign-in: failures older than the window no longer count towards a lock.
alter table users add column if not exists last_failed_login_at timestamptz;

insert into settings (key, value) values ('security', '{"unlockMinutes": 15}') on conflict do nothing;
