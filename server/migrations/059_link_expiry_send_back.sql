-- 059 (the owner, 16 Nov 2026: "They need to put a signing date so give an option for users to correct and resend
-- also links work for 1 week before expiring starting from now"):
-- * every Forms link HR sends works 7 days (Puriflow Forms enforces it); links already out run 7 days from now
-- * a copy that came back incomplete is sent back to be corrected: not filed, its link stopped, a new one sent
alter table signing_items add column if not exists expires_at timestamptz;
alter table signing_items add column if not exists returned_at timestamptz;
alter table signing_items add column if not exists return_note text;
alter table candidate_requests add column if not exists expires_at timestamptz;
alter table candidate_requests add column if not exists returned_at timestamptz;
alter table candidate_requests add column if not exists return_note text;
update signing_items set expires_at = now() + interval '7 days' where expires_at is null;
update candidate_requests set expires_at = now() + interval '7 days' where expires_at is null;
