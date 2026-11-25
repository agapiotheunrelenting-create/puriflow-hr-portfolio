-- 029: a code counts as sent only when HR sends it (the owner, 15 Oct 2026: creating a code and closing the window
-- showed the candidate as "Assessment sent"). Codes created before this are taken as sent. A hidden code stays off
-- the Results lists; it still shows on the candidate.
alter table attempts add column if not exists sent_at timestamptz;
alter table attempts add column if not exists sent_via text;
alter table attempts add column if not exists hidden_at timestamptz;
update attempts set sent_at = created_at where sent_at is null;
