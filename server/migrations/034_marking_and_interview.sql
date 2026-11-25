-- 034 (the owner, 21 Oct 2026): a result marked again under fairer rules says what it was before; HR chooses the
-- questions to ask at the interview; and how long a candidate went without typing on a question is kept.
alter table attempts add column if not exists remarked jsonb;        -- { at, before, after, version }
alter table attempts add column if not exists interview_check int[]; -- HR's list of questions to ask (null: the three picked)
alter table answers add column if not exists max_idle_ms int not null default 0;
