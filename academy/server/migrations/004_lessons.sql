-- Lessons arrive from content/academy/lessons as drafts; the owner reviews and approves them in the Academy
-- (signed in from HR), which publishes them. Learners only ever see published versions.

alter table lesson_versions
  add column module text,
  add column summary text not null default '';

-- the frozen fields now include the module, summary, length and order
create or replace function lesson_versions_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.state <> 'draft' then raise exception 'Only a draft lesson version can be deleted'; end if;
    return old;
  end if;
  if old.state in ('approved', 'published', 'retired') and (
       new.content_hash is distinct from old.content_hash or new.body is distinct from old.body
    or new.title is distinct from old.title or new.objectives is distinct from old.objectives
    or new.sources is distinct from old.sources or new.tracks is distinct from old.tracks
    or new.milestone is distinct from old.milestone or new.section is distinct from old.section
    or new.module is distinct from old.module or new.summary is distinct from old.summary
    or new.minutes is distinct from old.minutes or new.sort is distinct from old.sort) then
    raise exception 'An approved lesson version cannot be changed: make a new version';
  end if;
  if new.state is distinct from old.state and not (
       (old.state = 'draft' and new.state = 'in_review')
    or (old.state = 'in_review' and new.state in ('draft', 'approved'))
    or (old.state = 'approved' and new.state in ('published', 'retired'))
    or (old.state = 'published' and new.state = 'retired')) then
    raise exception 'A lesson version cannot go from % to %', old.state, new.state;
  end if;
  if new.state = 'approved' and old.state <> 'approved' and (new.approved_by is null or new.approved_at is null) then
    raise exception 'Approval needs the approver and the time';
  end if;
  return new;
end $$;

-- which exact content a review was about (a draft can change after notes are left on it)
alter table content_reviews
  add column content_hash text,
  add column reviewer_email text;

-- The owner's review sessions: opened by a one-time signed link from HR, separate from learners' sign-in.
create table reviewer_sessions (
  token_hash text primary key,
  hr_user text not null,
  name text not null,
  email text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- a learner's attempts at a lesson's marked questions (the latest pass is kept on lesson_progress)
alter table lesson_progress add column attempts int not null default 0;
