-- Hiring documents (the owner, 5 Nov 2026).
-- A document HR has checked against the original (an ID, a degree, a certificate) is ticked as verified: who and when.
alter table documents add column if not exists verified_by int references users(id) on delete set null;
alter table documents add column if not exists verified_at timestamptz;

-- A link asking a candidate for the documents still missing from their application. Only the link's hash is kept; it
-- works until it expires or HR makes a new one, and takes a limited number of files.
create table if not exists document_requests (
  id            serial primary key,
  candidate_id  int not null references candidates(id) on delete cascade,
  token_hash    text not null unique,
  wanted        text[] not null,
  made_by       int references users(id) on delete set null,
  made_at       timestamptz not null default now(),
  expires_at    timestamptz not null,
  files         int not null default 0,
  last_upload_at timestamptz,
  revoked_at    timestamptz
);
create index if not exists document_requests_candidate on document_requests(candidate_id, made_at desc);
