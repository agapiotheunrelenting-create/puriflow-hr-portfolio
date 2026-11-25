-- 009: one employee file per hired candidate, one active contract per employee, when a
-- contract's Word document was last generated, and the values used for every filed letter.

-- A candidate is hired once. Should an older double click have made two files, the later
-- file is kept but loses the link, so the unique index can be created. It is also marked, so it
-- doesn't show as a second person on Pay, Leave or Contracts: set to "left" with the reason, a
-- note on the file for HR to move anything recorded on it to the first file and delete it, and
-- an entry in the audit log.
with dup as (
  select e.id, o.id as first_id, o.employee_no as first_no
    from employees e
    join lateral (select o.id, o.employee_no from employees o where o.candidate_id = e.candidate_id and o.id < e.id order by o.id limit 1) o on true
   where e.candidate_id is not null),
marked as (
  update employees e
     set candidate_id = null, status = 'left', updated_at = now(),
         end_reason = 'Duplicate of employee file ' || coalesce(d.first_no, '#' || d.first_id) || ', made by a double click before the update. Check it and delete it.'
    from dup d where e.id = d.id
  returning e.id, e.employee_no, d.first_id, d.first_no),
noted as (
  insert into employee_notes (employee_id, kind, title, body)
  select id, 'note', 'Duplicate employee file',
         'This file was made a second time for the same candidate (a double click before the update), so it was marked as left. ' ||
         'The first file is ' || coalesce(first_no, '#' || first_id) || '. Move anything recorded only here (leave, notes, pay figures, documents) to that file, then delete this one.'
    from marked
  returning employee_id)
insert into audit_log (actor, action, entity, entity_id, detail)
select 'system', 'employee.duplicate_marked', 'employee', id::text, jsonb_build_object('employeeNo', employee_no, 'duplicateOf', first_id, 'duplicateOfNo', first_no)
  from marked;
create unique index employees_candidate_once on employees(candidate_id) where candidate_id is not null;

-- Only one contract is in force per employee: making a version active supersedes the old one first.
update employment_contracts c set status = 'superseded', updated_at = now()
 where status = 'active'
   and exists (select 1 from employment_contracts o where o.employee_id = c.employee_id and o.status = 'active' and o.id > c.id);
create unique index contracts_one_active on employment_contracts(employee_id) where status = 'active';
create index contracts_status on employment_contracts(status, updated_at desc);
create index contracts_supersedes on employment_contracts(supersedes);
alter table employment_contracts add column generated_at timestamptz;

-- Letters and offer letters filed on an employee or candidate, with the values they were made from (encrypted).
create table generated_letters (
  id bigserial primary key,
  owner_type text not null check (owner_type in ('candidate','employee')),
  owner_id int not null,
  template_key text not null,
  title text not null,
  values_enc text,
  -- the values go with the filed document: deleting it (by hand or by the POPIA clean-up) deletes them too
  document_id int not null references documents(id) on delete cascade,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index generated_letters_owner on generated_letters(owner_type, owner_id, created_at desc);
create index generated_letters_document on generated_letters(document_id);

-- Contracts and letters filed in the first version (all under "Contract / letter"). Letters get their own
-- category (a file made from a template that isn't a contract, named "<template> - <name>"), and letters made
-- from a template are listed with the employee's letters (their values weren't kept).
update documents d set category = 'letter'
 where d.category = 'contract' and d.owner_type in ('employee','candidate')
   and (d.filename ilike 'Letter of %' or d.filename ilike 'Employment Verification%'
        or exists (select 1 from doc_templates t where d.filename ilike t.title || ' - %' and (t.key || ' ' || t.title) !~* 'contract'));
insert into generated_letters (owner_type, owner_id, template_key, title, document_id, created_by, created_at)
select d.owner_type, d.owner_id, t.key, t.title, d.id, d.uploaded_by, d.uploaded_at
  from documents d join doc_templates t on d.filename ilike t.title || ' - %'
 where d.category = 'letter' and d.owner_type in ('employee','candidate');

-- Each current employee's filed contract goes into the register as the contract in force, so nobody is listed
-- as having no contract. The first version kept no contract values: the newest Word file made from the template
-- and the newest other copy (usually the signed one HR uploaded) are linked, and the note asks HR to check them.
with files as (
  select d.owner_id as employee_id, d.id, d.filename, d.uploaded_at,
         d.filename ilike 'Contract of Employment - %'
           or exists (select 1 from doc_templates t where d.filename ilike t.title || ' - %' and (t.key || ' ' || t.title) ~* 'contract') as generated
    from documents d join employees e on e.id = d.owner_id
   where d.owner_type = 'employee' and d.category = 'contract' and e.status <> 'left'
     and not exists (select 1 from employment_contracts c where c.employee_id = d.owner_id)),
per as (
  select employee_id,
         (array_agg(id order by uploaded_at desc, id desc) filter (where generated))[1] as document_id,
         (array_agg(id order by uploaded_at desc, id desc) filter (where not generated))[1] as signed_document_id,
         string_agg(filename, ', ' order by uploaded_at, id) as names,
         max(uploaded_at) as at
    from files group by employee_id),
made as (
  insert into employment_contracts (employee_id, title, status, version, document_id, signed_document_id, effective_date, notes, created_at, updated_at)
  select p.employee_id, 'Contract of Employment', 'active', 1, p.document_id, p.signed_document_id, e.start_date,
         'Recorded from the contract filed before the update (' || p.names || '). Its details were not kept then: check the file, and upload the signed copy if it is missing.',
         p.at, p.at
    from per p join employees e on e.id = p.employee_id
  returning id)
insert into contract_events (contract_id, action, to_status, note)
select id, 'created', 'active', 'Recorded from the contract documents filed before the update' from made;
