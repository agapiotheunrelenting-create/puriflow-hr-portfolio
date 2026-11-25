-- 056 (the owner, 16 Nov 2026): a candidate asked, through one Puriflow Forms link, for the details and documents HR
-- ticks (ID, bank letter, emergency contact, address, bank details, tax number…). One row per link: the link (sealed),
-- its request id (rid) so what comes back to the inbox is matched to the candidate, what was asked, and the filed copy.
create table if not exists candidate_requests (
  id serial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  rid text not null unique,
  link_id text,
  link_enc text,
  asked jsonb not null default '{}',
  sent_by int references users(id) on delete set null,
  sent_at timestamptz not null default now(),
  document_id int references documents(id) on delete set null,
  filed_by int references users(id) on delete set null,
  filed_at timestamptz
);
create index if not exists candidate_requests_candidate on candidate_requests(candidate_id, sent_at desc);
