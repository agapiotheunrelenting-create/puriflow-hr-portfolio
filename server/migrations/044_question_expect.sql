-- 044: what a strong answer covers, for each question on a candidate's list (the owner, 26 Oct 2026: "I may not have
-- time to always type it in… the system should automatically say: this is the answer you should expect"). Written
-- by the AI when a question is added (or the list is opened), kept with the question; the interviewer ticks the points
-- they hear instead of typing. Cleared when the question's words change, so it's written again for the new words.
alter table candidate_questions add column if not exists expect jsonb;
alter table candidate_questions add column if not exists heard int[] not null default '{}';
