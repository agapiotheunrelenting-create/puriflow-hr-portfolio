-- Questions to ask a candidate (the owner, 25 Oct 2026): one list per candidate, prepared before or during their
-- interviews from the test review's and the CV check's suggestions, the AI's follow-ups while scoring, and HR's own.
-- Ticked as asked in an interview, with a note of the answer. Notes only: they never change the interview's score.
create table if not exists candidate_questions (
  id serial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  text text not null,
  source text not null default 'mine' check (source in ('mine', 'test', 'cv', 'ai')),
  position int not null default 0,
  asked_at timestamptz,
  asked_in int references interviews(id) on delete set null,
  answer text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists candidate_questions_candidate on candidate_questions(candidate_id, position, id);
