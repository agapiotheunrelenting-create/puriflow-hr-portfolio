-- 064 (the owner, 22 Nov 2026: "a general link like how it works in render where I can send to employees that are not
-- on file so they can fill in the details needed"): what comes back through the general details link waits here
-- (protected: the answers sealed, the files encrypted) until HR adds the person as a new employee, files it on someone
-- already on file, or deletes it. The link itself is in settings ('details_link'): a new one stops the old.
create table if not exists details_intake (
  id serial primary key,
  name text not null,
  cell text,
  answers_enc text not null,
  signature_enc text,
  signed_at timestamptz not null default now(),
  filed_employee_id int references employees(id) on delete set null,
  filed_by int references users(id) on delete set null,
  filed_at timestamptz,
  payroll_document_id int references documents(id) on delete set null
);
create index if not exists details_intake_waiting on details_intake(signed_at desc) where filed_at is null;

create table if not exists details_intake_files (
  id serial primary key,
  intake_id int not null references details_intake(id) on delete cascade,
  kind text not null,
  filename text not null,
  mime text not null,
  size int not null,
  data bytea not null
);
