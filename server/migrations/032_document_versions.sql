-- Before & after, and templates in versions (owner, 19 Oct 2026).

-- Word templates (contracts and letters) in versions: wording is changed in a draft, checked, then finalised. Documents
-- are always made from the final version, which doc_templates keeps as before (a template with only a draft has no row
-- there yet, so nothing can be made from it).
create table doc_template_versions (
  id serial primary key,
  template_key text not null,
  version int not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'final', 'superseded')),
  title text not null,
  description text,
  data bytea not null,
  placeholders jsonb not null default '[]',
  -- why this version was made (shown in its history)
  note text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  finalised_by int references users(id) on delete set null,
  finalised_at timestamptz,
  unique (template_key, version)
);
create unique index doc_template_versions_one_draft on doc_template_versions(template_key) where status = 'draft';
create unique index doc_template_versions_one_final on doc_template_versions(template_key) where status = 'final';
-- the templates in use now are version 1
insert into doc_template_versions (template_key, version, status, title, description, data, placeholders, note, created_at, updated_at, finalised_at)
select key, 1, 'final', title, description, data, placeholders, case when origin = 'seed' then 'Supplied with Puriflow HR' else 'Uploaded' end, updated_at, updated_at, updated_at
  from doc_templates;

-- The printed wording of the HR forms (labels, fixed notices, signing lines), in versions like the Word templates.
-- Each version holds the whole wording, so a final version never changes when the built-in wording does.
create table form_wording_versions (
  id serial primary key,
  kind text not null,
  version int not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'final', 'superseded')),
  wording jsonb not null default '{}',
  note text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  finalised_by int references users(id) on delete set null,
  finalised_at timestamptz,
  unique (kind, version)
);
create unique index form_wording_versions_one_draft on form_wording_versions(kind) where status = 'draft';
create unique index form_wording_versions_one_final on form_wording_versions(kind) where status = 'final';

-- The wording a document was finalised with (null: the built-in wording).
alter table hr_documents add column wording_version int;
-- What the form held after each save, so "as first saved" and every correction can be shown exactly.
alter table hr_document_events add column data_enc text;

-- A corrected letter is the next version of the letter it corrects; the first one stays on file.
alter table generated_letters add column family_id bigint;
alter table generated_letters add column version int not null default 1;
alter table generated_letters add column corrects_id bigint references generated_letters(id) on delete set null;
alter table generated_letters add column reason text;
update generated_letters set family_id = id where family_id is null;
alter table generated_letters alter column family_id set not null;
create index generated_letters_family on generated_letters(family_id, version);
