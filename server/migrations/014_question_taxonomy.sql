-- 014: question bank categories from the master spec (§16 question type, §15 focus) and employee knowledge
-- questions (§18) kept apart from recruitment questions by audience. source_type/source_ref let Puriflow
-- Academy modules feed questions later without another schema change.
alter table questions add column if not exists style text;
alter table questions add column if not exists focus text check (focus in ('capability','role','industry'));
alter table questions add column if not exists audience text not null default 'candidate' check (audience in ('candidate','employee'));
alter table questions add column if not exists source_type text check (source_type in ('manual','hr_content','academy'));
alter table questions add column if not exists source_ref text;
create index if not exists questions_audience on questions(audience, status);
