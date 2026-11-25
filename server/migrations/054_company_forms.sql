-- 054 (the owner, 11 Nov 2026): "add an option for them to attach any other documents I may request from them" and
-- the accountants' payroll form (Employee Particulars) for workers to fill in. Asked, they chose HR's own upload link
-- (each file filed under its kind and read by the AI), the form kept in Settings as a sendable form, and its details
-- read back by the AI for HR to add to the file.

-- An upload link can ask an employee for documents too, not only a candidate.
alter table document_requests alter column candidate_id drop not null;
alter table document_requests add column if not exists employee_id int references employees(id) on delete cascade;
alter table document_requests drop constraint if exists document_requests_owner;
alter table document_requests add constraint document_requests_owner check ((candidate_id is null) <> (employee_id is null));
create index if not exists document_requests_employee on document_requests(employee_id, made_at desc);

-- Company forms HR sends to fill in (the payroll form first): the PDF is kept encrypted with the documents
-- (owner_type 'template'); what comes back is filed under `category`, protected; `for_new` ticks it for new employees.
create table if not exists company_forms (
  id serial primary key,
  title text not null,
  document_id int references documents(id) on delete set null,
  category text not null default 'payroll',
  for_new boolean not null default true,
  active boolean not null default true,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A company form can go out to fill in and sign like any other document.
alter table signing_items drop constraint if exists signing_items_kind_check;
alter table signing_items add constraint signing_items_kind_check check (kind in ('contract', 'hrdoc', 'letter', 'file', 'form'));
