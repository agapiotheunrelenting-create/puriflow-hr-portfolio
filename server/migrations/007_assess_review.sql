-- 007: AI first-marking queue, HR confirmation note, and what an AI-generated template was asked for.

-- The background AI review claims an attempt by stamping it, so two sweeps never mark the same
-- test and a claim left behind by a restart is picked up again after 15 minutes.
alter table attempts add column ai_claimed_at timestamptz;
-- The note HR writes when confirming the result (also in the stage history and the audit log).
alter table attempts add column if not exists confirm_note text;
create index attempts_review_queue on attempts(review_status, submitted_at) where status = 'submitted';
create index attempts_retake_of on attempts(retake_of) where retake_of is not null;

-- Inputs used to build a template (vacancy, seniority, competencies, counts, difficulty, notes).
alter table assessment_templates add column generation jsonb;
create index assessment_templates_role on assessment_templates(role_id, status);
