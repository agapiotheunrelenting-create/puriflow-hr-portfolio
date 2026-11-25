-- 046 (the owner, 1 Nov 2026): documents sent to an employee to sign online, through Puriflow Forms. One row per
-- document per sending: the Forms link (sealed: it opens the document), its request id (rid) so the signed copy coming
-- back to the inbox can be matched, and the signed copy once it's filed on the employee.
create table if not exists signing_items (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  kind text not null check (kind in ('contract', 'hrdoc', 'letter')),
  ref_id bigint not null,
  title text not null,
  rid text not null unique,
  link_id text,
  link_enc text,
  sent_by int references users(id) on delete set null,
  sent_at timestamptz not null default now(),
  signed_document_id int references documents(id) on delete set null,
  filed_by int references users(id) on delete set null,
  filed_at timestamptz,
  cancelled_at timestamptz
);
create index if not exists signing_items_employee on signing_items(employee_id, sent_at desc);
