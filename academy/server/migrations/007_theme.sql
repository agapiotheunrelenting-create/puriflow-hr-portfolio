-- Each learner's look (the owner, 13 Oct 2026), kept with the learner so it follows them to any phone.
-- 'auto' matches the phone (Clear Water by day, Midnight Tide at night); empty means never chosen.
alter table learners add column if not exists theme text;
