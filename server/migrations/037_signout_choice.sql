-- How long each person stays signed in without activity (the owner, 25 Oct 2026: "add the filter so I can select the
-- time"): 15, 30, 60 or 120 minutes; null keeps the company's default. A Director sets the longest allowed for everyone
-- (settings key 'signout', {"maxMinutes": n}).
alter table users add column if not exists idle_minutes int check (idle_minutes in (15, 30, 60, 120));
