-- Employee knowledge checks draw on Puriflow Academy (spec 17 Oct 2026 §27–28): the questions of every published
-- lesson are copied into the bank as employee questions, with the Academy tracks that take each lesson.
alter table questions add column if not exists tracks text[];
create index if not exists questions_tracks on questions using gin(tracks) where source_type = 'academy';
