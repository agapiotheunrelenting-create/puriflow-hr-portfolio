-- 065 (the owner, 22 Nov 2026: "not all the candidates may be able to join the interviews … send the … profile for
-- someone who's scheduled for an interview … a list of a few questions, especially the ones that I read off the CV …
-- another link I can share to someone … ask a few questions, perhaps maybe a scoreboard"). A link HR shares with an
-- interviewer who isn't in the app: the candidate's profile, the questions chosen for them, and a scoreboard they send
-- back. One row per link; only the token's hash is kept (the link itself sealed, for HR to share again).
create table if not exists interviewer_links (
  id serial primary key,
  interview_id int not null references interviews(id) on delete cascade,
  candidate_id int not null references candidates(id) on delete cascade,
  -- who it's for, as HR typed it
  name text not null,
  token_hash text not null unique,
  link_enc text,
  -- the questions chosen when it was made: [{id, text, why, source}]
  questions jsonb not null default '[]',
  -- whether the CV itself opens from the link
  include_cv boolean not null default true,
  made_by int references users(id) on delete set null,
  made_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  opened_at timestamptz,
  -- their scores as they go (so a refresh or another device loses nothing), then what they sent
  draft jsonb,
  result jsonb,
  submitted_at timestamptz
);
create index if not exists interviewer_links_interview on interviewer_links(interview_id, made_at desc);
