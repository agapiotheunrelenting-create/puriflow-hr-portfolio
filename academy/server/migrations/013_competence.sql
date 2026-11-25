-- Competence on Home (owner, 18 Oct 2026): the learner's latest knowledge-check result, as HR marked it, sent over the
-- signed link. Null until their first check is marked.
alter table learners add column if not exists competence_pct int check (competence_pct between 0 and 100);
alter table learners add column if not exists competence_at timestamptz;
