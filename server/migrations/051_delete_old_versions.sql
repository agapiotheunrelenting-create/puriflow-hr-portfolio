-- Older versions' files may be deleted (the owner, 10 Nov 2026: "i cant delete some of the duplicate files"; asked,
-- they chose "Allow deleting any old version"). The personnel file kept every version of a contract and of an HR
-- document (Duties & Responsibilities v1 and v2, each as Word and PDF), and the guards below refused any change to a
-- sent contract or a finalised document, so those files could never go. Now the file of a replaced or cancelled
-- contract version, and the Word or PDF of a superseded or voided HR document version, may be deleted: only by the
-- app's delete (documents.ts), which sets puriflow.delete_old_file for that one transaction; the delete's
-- "on delete set null" then clears the version's link to the file and nothing else. Current versions are unchanged.

create or replace function hr_documents_guard() returns trigger language plpgsql as $$
declare
  demo boolean;
  chk hr_documents%rowtype;
begin
  if tg_op = 'DELETE' then
    select e.is_demo into demo from employees e where e.id = old.employee_id;
    -- the employee is gone (cascade) or is demonstration data
    if demo is null or demo then return old; end if;
    raise exception 'HR documents are never deleted. Void the document instead.' using errcode = 'P0001';
  end if;

  -- An older version's Word or PDF may be deleted from the personnel file (the owner, 10 Nov 2026): only through the
  -- app's delete, which sets puriflow.delete_old_file for that one transaction, and nothing else about the version
  -- changes (its record and the files' sha256 stay).
  if old.status in ('superseded','void') and coalesce(current_setting('puriflow.delete_old_file', true), '') = 'on'
     and (new.docx_document_id is null or new.docx_document_id is not distinct from old.docx_document_id)
     and (new.pdf_document_id is null or new.pdf_document_id is not distinct from old.pdf_document_id) then
    chk := new;
    chk.docx_document_id := old.docx_document_id;
    chk.pdf_document_id := old.pdf_document_id;
    if to_jsonb(chk) = to_jsonb(old) then return new; end if;
  end if;

  if new.id <> old.id or new.family_id <> old.family_id or new.version <> old.version
     or new.kind <> old.kind or new.employee_id <> old.employee_id
     or new.supersedes_id is distinct from old.supersedes_id
     or new.revision_reason is distinct from old.revision_reason
     or new.created_at <> old.created_at then
    select e.is_demo into demo from employees e where e.id = old.employee_id;
    if not coalesce(demo, false) then
      raise exception 'The identity of an HR document never changes.' using errcode = 'P0001';
    end if;
  end if;

  if old.status = 'draft' then
    if new.status not in ('draft','final','void') then
      raise exception 'A draft can only be finalised or voided.' using errcode = 'P0001';
    end if;
    return new;
  end if;

  select e.is_demo into demo from employees e where e.id = old.employee_id;
  if coalesce(demo, false) then return new; end if;

  if new.title is distinct from old.title
     or new.data_enc is distinct from old.data_enc
     or new.signers_enc is distinct from old.signers_enc
     or new.content_hash is distinct from old.content_hash
     or new.docx_document_id is distinct from old.docx_document_id
     or new.pdf_document_id is distinct from old.pdf_document_id
     or new.docx_sha256 is distinct from old.docx_sha256
     or new.pdf_sha256 is distinct from old.pdf_sha256
     or new.finalised_by is distinct from old.finalised_by
     or new.finalised_at is distinct from old.finalised_at then
    raise exception 'A finalised HR document can''t be changed. Use Revise to make a new version.' using errcode = 'P0001';
  end if;

  if old.status = new.status then
    if new.void_reason is distinct from old.void_reason or new.voided_at is distinct from old.voided_at
       or new.superseded_at is distinct from old.superseded_at then
      raise exception 'A finalised HR document can''t be changed.' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if old.status = 'final' and new.status in ('superseded','void') then return new; end if;
  raise exception 'An HR document can''t move from % to %.', old.status, new.status using errcode = 'P0001';
end $$;

create or replace function employment_contracts_guard() returns trigger language plpgsql as $$
declare
  demo boolean;
  chk employment_contracts%rowtype;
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
  -- An older version's file (replaced or cancelled) may be deleted from the personnel file (the owner, 10 Nov 2026):
  -- only through the app's delete, which sets puriflow.delete_old_file for that one transaction, and nothing else
  -- about the version changes.
  if old.status in ('superseded','cancelled') and coalesce(current_setting('puriflow.delete_old_file', true), '') = 'on'
     and (new.document_id is null or new.document_id is not distinct from old.document_id)
     and (new.signed_document_id is null or new.signed_document_id is not distinct from old.signed_document_id) then
    chk := new;
    chk.document_id := old.document_id;
    chk.signed_document_id := old.signed_document_id;
    if to_jsonb(chk) = to_jsonb(old) then return new; end if;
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
