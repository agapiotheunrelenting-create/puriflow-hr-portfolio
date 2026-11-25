-- 066 (the owner, 22 Nov 2026: "let them see the full scorecard with look-fors too … a brief history or summary of the
-- candidate that is not in paragraph but quick scannable points, perhaps summarized by AI"). The interview's scorecard
-- as it was when the link was made (scored the way the panel scores it), and the candidate's brief in points.
alter table interviewer_links add column if not exists scorecard jsonb;
alter table interviewer_links add column if not exists brief jsonb;
-- the AI brief: being written, or why it couldn't be (the points from the CV reading show meanwhile)
alter table interviewer_links add column if not exists brief_state text check (brief_state in ('writing', 'failed'));
