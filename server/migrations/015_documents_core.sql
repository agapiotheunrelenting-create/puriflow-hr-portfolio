-- 015: the HR document foundation (master spec §3, §4, §5, §8, §9, §26, §28, §41).
-- Authorised signatories with a signature style or an uploaded signature; versioned HR documents
-- that can't be changed once final (the database refuses, not only the app); their frozen
-- signatures and a field-level history; and server-side form drafts per person.

-- ---------------------------------------------------------------- signatories (authorised representatives)
create table signatories (
  id serial primary key,
  -- optional link to the person's login (one signatory per login)
  user_id int references users(id) on delete set null,
  first_name text not null,
  last_name text not null,
  designation text not null,
  initials text not null,
  email text,
  phone text,
  signature_style text not null default 'formal'
    check (signature_style in ('sans','elegant','formal','executive','restrained','classic')),
  -- 'style': the name typed in the chosen style; 'image': the uploaded signature picture
  signature_mode text not null default 'style' check (signature_mode in ('style','image')),
  -- the uploaded picture, cleaned to a transparent PNG and encrypted (AES-256-GCM, DATA_KEY)
  signature_image bytea,
  signature_image_at timestamptz,
  active boolean not null default true,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (signature_mode = 'style' or signature_image is not null)
);
create unique index signatories_user_once on signatories(user_id) where user_id is not null;
create index signatories_active on signatories(active, last_name, first_name);

create function signatories_never_deleted() returns trigger language plpgsql as $$
begin
  raise exception 'Signatories are never deleted. Mark the signatory inactive instead.' using errcode = 'P0001';
end $$;
create trigger signatories_never_deleted before delete on signatories
  for each row execute function signatories_never_deleted();

-- ---------------------------------------------------------------- versioned HR documents
create table hr_documents (
  id serial primary key,
  -- every version of one document shares the family id (the id of version 1)
  family_id int not null,
  version int not null default 1 check (version >= 1),
  supersedes_id int references hr_documents(id),
  kind text not null,
  employee_id int not null references employees(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft','final','superseded','void')),
  title text not null,
  -- the form's values (sealed JSON)
  data_enc text,
  -- who signed, as at finalising (sealed JSON; the pictures are in hr_document_signatures)
  signers_enc text,
  -- sha256 of kind, title, data and signers (with each picture's sha256) at finalising
  content_hash text,
  docx_document_id int references documents(id) on delete set null,
  pdf_document_id int references documents(id) on delete set null,
  docx_sha256 text,
  pdf_sha256 text,
  -- why this version was made (every version after the first)
  revision_reason text,
  void_reason text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  finalised_by int references users(id) on delete set null,
  finalised_at timestamptz,
  superseded_at timestamptz,
  voided_by int references users(id) on delete set null,
  voided_at timestamptz,
  unique (family_id, version),
  check (status in ('draft','void') or (content_hash is not null and finalised_at is not null)),
  check (version = 1 or revision_reason is not null),
  check (status <> 'void' or void_reason is not null)
);
create index hr_documents_employee on hr_documents(employee_id, kind, family_id, version desc);
create index hr_documents_status on hr_documents(status, updated_at desc);
-- one open draft and one final per document at a time
create unique index hr_documents_one_draft on hr_documents(family_id) where status = 'draft';
create unique index hr_documents_one_final on hr_documents(family_id) where status = 'final';
create index hr_documents_files on hr_documents(pdf_document_id, docx_document_id);

-- A final, superseded or void document is frozen: its content, signers, files and history fields
-- never change. Allowed: final → superseded (its revision was finalised) and final → void (with a
-- reason). Rows of demonstration employees (employees.is_demo) may be removed with the demo data.
create function hr_documents_guard() returns trigger language plpgsql as $$
declare
  demo boolean;
begin
  if tg_op = 'DELETE' then
    select e.is_demo into demo from employees e where e.id = old.employee_id;
    -- the employee is gone (cascade) or is demonstration data
    if demo is null or demo then return old; end if;
    raise exception 'HR documents are never deleted. Void the document instead.' using errcode = 'P0001';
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
create trigger hr_documents_guard before update or delete on hr_documents
  for each row execute function hr_documents_guard();

-- ---------------------------------------------------------------- signatures frozen at finalising
create table hr_document_signatures (
  id serial primary key,
  document_id int not null references hr_documents(id) on delete cascade,
  position int not null,
  party text not null check (party in ('employer','employee','witness','other')),
  signatory_id int references signatories(id),
  -- name, designation, initials, role line, date and style as printed (sealed JSON)
  details_enc text not null,
  -- the signature picture as printed (encrypted PNG); null = a blank line signed by hand
  image bytea,
  image_sha256 text,
  created_at timestamptz not null default now(),
  unique (document_id, position)
);

-- Signatures are written only while their document is still a draft (in the same transaction that
-- finalises it) and are never changed or removed afterwards.
create function hr_document_signatures_guard() returns trigger language plpgsql as $$
declare
  st text;
  emp int;
  demo boolean;
begin
  select d.status, d.employee_id into st, emp from hr_documents d where d.id = coalesce(new.document_id, old.document_id);
  if tg_op = 'INSERT' then
    if st = 'draft' then return new; end if;
    raise exception 'Signatures are added only when a draft is finalised.' using errcode = 'P0001';
  end if;
  -- the document itself is being removed (demo data or its employee)
  if st is null then return coalesce(new, old); end if;
  select e.is_demo into demo from employees e where e.id = emp;
  if demo is null or demo then return coalesce(new, old); end if;
  raise exception 'A signature on a finalised HR document can''t be removed or replaced.' using errcode = 'P0001';
end $$;
create trigger hr_document_signatures_guard before insert or update or delete on hr_document_signatures
  for each row execute function hr_document_signatures_guard();

-- ---------------------------------------------------------------- history (who, when, what changed)
create table hr_document_events (
  id bigserial primary key,
  document_id int not null references hr_documents(id) on delete cascade,
  at timestamptz not null default now(),
  by_user int references users(id) on delete set null,
  action text not null,
  from_status text,
  to_status text,
  -- field-level changes [{field, old, new}] (sealed JSON: values can be personal)
  changes_enc text,
  note text
);
create index hr_document_events_document on hr_document_events(document_id, at);

create function hr_document_events_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from hr_documents d where d.id = old.document_id) then return old; end if;
  if tg_op = 'UPDATE' and new.by_user is null and old.by_user is not null
     and new.action = old.action and new.at = old.at and new.changes_enc is not distinct from old.changes_enc then
    return new; -- a deleted login (set null)
  end if;
  raise exception 'The history of an HR document can''t be changed.' using errcode = 'P0001';
end $$;
create trigger hr_document_events_guard before update or delete on hr_document_events
  for each row execute function hr_document_events_guard();

-- ---------------------------------------------------------------- form drafts (autosave per person)
create table form_drafts (
  id serial primary key,
  user_id int not null references users(id) on delete cascade,
  -- what is being filled in (e.g. written_warning) and which one (e.g. new:employee:12, doc:45)
  kind text not null,
  key text not null,
  title text,
  data_enc text not null,
  revision int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, kind, key)
);
create index form_drafts_user on form_drafts(user_id, updated_at desc);
