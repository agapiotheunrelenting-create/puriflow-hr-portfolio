-- 043: a scorecard of its own for every interview (the owner, 25 Oct 2026: "I don't want everyone to always get the
-- same questions… the level will be the same"; the admin roles "at least experienced", the entry-level questions "too
-- shallow"). When an interview is booked, the AI writes its scorecard from the role's pack at the vacancy's level: the
-- same parts, points and 1–5 scoring, the calculations and knock-outs as they are, every other question new. It is
-- kept as its own scorecard (origin 'generated', one series per interview), so HR can read and edit it, and nobody
-- else's interview changes with it.
alter table interview_templates drop constraint if exists interview_templates_origin_check;
alter table interview_templates add constraint interview_templates_origin_check check (origin in ('seed', 'edited', 'generated'));

-- while the AI writes an interview's questions, and why it couldn't when it fails
alter table interviews add column if not exists scorecard_state text check (scorecard_state in ('writing', 'failed'));
alter table interviews add column if not exists scorecard_note text;
alter table interviews add column if not exists scorecard_since timestamptz;
