-- 068 (the owner, 23 Nov 2026: "a leaver's final pay is pre-filled with leave pay and notice in lieu"): whether a
-- leaver's notice was worked or paid in lieu, recorded with their last day, so Pay's "Fill this month" adds the notice pay.
alter table employees add column if not exists end_notice text check (end_notice in ('worked', 'paid'));
