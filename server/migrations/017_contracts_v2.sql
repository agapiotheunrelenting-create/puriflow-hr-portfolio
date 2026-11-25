-- Contracts v2 (master spec §2, §5, §6, §7, §9).

-- §2 Contract type on the employee, with probation and end dates. The free-text "nature of employment" stays as
-- the wording printed in documents; the type is read from it where that is unambiguous, otherwise left for HR.
alter table employees add column if not exists contract_type text
  check (contract_type in ('permanent','temporary','probationary','part_time','fixed_term','other'));
alter table employees add column if not exists contract_type_other text;
alter table employees add column if not exists probation_end_date date;
alter table employees add column if not exists contract_end_date date;
update employees set contract_type = case
    when employment_type ilike '%fixed%' then 'fixed_term'
    when employment_type ilike '%temporar%' then 'temporary'
    when employment_type ilike '%part%time%' then 'part_time'
    when employment_type ilike '%probation%' then 'probationary'
    when employment_type ilike '%permanent%' then 'permanent'
  end
 where contract_type is null;

-- §6 The authorised representative who signs for the employer.
alter table employment_contracts add column if not exists representative_id int references signatories(id);
-- The Word document of a contract that has left draft is the one that was sent: from then on it never changes.
alter table employment_contracts add column if not exists document_frozen boolean not null default false;
update employment_contracts set document_frozen = true where status <> 'draft' and document_id is not null;
-- the representative applied their own signature to that document (only they can, when they send it)
alter table employment_contracts add column if not exists employer_signed boolean not null default false;

-- §5 Once a contract has been sent, what was sent and signed can't be changed or removed: corrections are a new
-- version. A wrongly filed signed copy is replaced only through the app (Director or Senior Manager, with a reason),
-- which sets puriflow.replace_signed_copy for that one transaction; the earlier copy stays on file.
create function employment_contracts_guard() returns trigger language plpgsql as $$
declare
  demo boolean;
begin
  select e.is_demo into demo from employees e where e.id = old.employee_id;
  -- the employee is being removed (cascade) or is sample data
  if demo is null or demo then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if old.status = 'draft' then return old; end if;
    raise exception 'A contract that has been sent is never deleted. Cancel it, or start a new version.' using errcode = 'P0001';
  end if;
  if old.status = 'draft' then return new; end if;
  if new.status = 'draft' then
    raise exception 'A contract that has been sent can''t go back to draft. Start a new version instead.' using errcode = 'P0001';
  end if;
  if new.values_enc is distinct from old.values_enc or new.template_key is distinct from old.template_key
     or new.employee_id <> old.employee_id or new.version <> old.version or new.title <> old.title
     or new.supersedes is distinct from old.supersedes or new.representative_id is distinct from old.representative_id then
    raise exception 'A contract that has been sent can''t be changed. Start a new version instead.' using errcode = 'P0001';
  end if;
  if old.document_frozen and (new.document_id is distinct from old.document_id or not new.document_frozen or new.employer_signed <> old.employer_signed) then
    raise exception 'The document that was sent can''t be changed or removed.' using errcode = 'P0001';
  end if;
  if old.signed_document_id is not null and new.signed_document_id is distinct from old.signed_document_id
     and coalesce(current_setting('puriflow.replace_signed_copy', true), '') <> 'on' then
    raise exception 'The signed copy can''t be changed or removed.' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger employment_contracts_guard before update or delete on employment_contracts
  for each row execute function employment_contracts_guard();

-- §28 HR user management: surname and contact number on each login (designation, initials and signature live on the
-- login's linked signatory record, so documents and the Logins screen show the same details).
alter table users add column if not exists surname text;
alter table users add column if not exists phone text;
