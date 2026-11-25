-- The owner (25 Oct 2026): after updating a vacancy, LinkedIn and Gumtree still got the first advert. An advert is
-- saved text, so a change to the details it's written from now names what changed here, until the advert is written
-- again from the new details or HR chooses to keep it as it is. Posting and approving wait until then.
alter table vacancies add column if not exists advert_stale_fields jsonb not null default '[]';
