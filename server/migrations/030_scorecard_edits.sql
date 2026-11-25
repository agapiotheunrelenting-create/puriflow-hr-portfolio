-- 030: scorecards edited in the app (the owner, 15 Oct 2026: "I'm trying to edit a scorecard"). Each save is a new
-- version in the same series (a role's first- or second-interview scorecard); interviews already scored keep theirs.
-- An edited scorecard stays in use when a new standard pack ships, until HR chooses the standard one again.
alter table interview_templates add column if not exists series text;
alter table interview_templates add column if not exists origin text not null default 'seed' check (origin in ('seed', 'edited'));
alter table interview_templates add column if not exists edited_by integer references users(id) on delete set null;
alter table interview_templates add column if not exists based_on integer references interview_templates(id) on delete set null;
alter table interview_templates add column if not exists created_at timestamptz not null default now();
update interview_templates set series = case when body->>'round' = 'second' then role_slug || '-second' else role_slug end where series is null;
create index if not exists interview_templates_series on interview_templates (series) where active;
