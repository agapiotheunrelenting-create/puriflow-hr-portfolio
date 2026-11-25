-- 004: full recruitment pipeline with history, scheduling, references, communication,
-- AI evaluation, assessment templates, versioned contracts and change history.

-- ---------------------------------------------------------------- pipeline stages
update candidates set stage = case stage
  when 'applied' then 'new'
  when 'test_sent' then 'assessment_sent'
  when 'tested' then 'assessment_completed'
  when 'interview' then 'interview_scheduled'
  when 'offer' then 'offer_pending'
  else stage end;
alter table candidates alter column stage set default 'new';
alter table candidates add column stage_changed_at timestamptz not null default now();
-- the first version kept no stage dates: the candidate's last change is the closest guess, so "days in stage"
-- and overdue alerts carry on from there instead of starting again at 0
update candidates set stage_changed_at = updated_at;
alter table candidates add column is_demo boolean not null default false;

create table candidate_stage_history (
  id bigserial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  from_stage text,
  to_stage text not null,
  at timestamptz not null default now(),
  by_user int references users(id) on delete set null,
  automatic boolean not null default false,
  note text
);
create index stage_history_candidate on candidate_stage_history(candidate_id, at);
insert into candidate_stage_history (candidate_id, from_stage, to_stage, at, automatic, note)
  select id, null, stage, updated_at, true, 'Stage carried over from the previous version (date approximate)' from candidates;

create table candidate_notes (
  id bigserial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  body text not null,
  by_user int references users(id) on delete set null,
  at timestamptz not null default now()
);
create index candidate_notes_candidate on candidate_notes(candidate_id, at desc);

create table candidate_messages (
  id bigserial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  channel text not null check (channel in ('whatsapp','email','phone','sms','in_person')),
  template text,
  subject text,
  body text,
  by_user int references users(id) on delete set null,
  at timestamptz not null default now()
);
create index candidate_messages_candidate on candidate_messages(candidate_id, at desc);

create table reference_checks (
  id serial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  referee_name text not null,
  referee_company text,
  relationship text,
  phone text,
  email text,
  status text not null default 'pending' check (status in ('pending','completed','unreachable','declined')),
  answers jsonb not null default '{}',
  rating smallint check (rating between 1 and 5),
  recommend text check (recommend in ('yes','reservations','no')),
  notes text,
  checked_by int references users(id) on delete set null,
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create index reference_checks_candidate on reference_checks(candidate_id);

-- ---------------------------------------------------------------- interviews: scheduling
alter table interviews add column scheduled_at timestamptz;
alter table interviews add column location text;
alter table interviews add column duration_min int not null default 60;
alter table interviews add column kind text not null default 'first' check (kind in ('first','second','panel','other'));
alter table interviews drop constraint if exists interviews_status_check;
alter table interviews add constraint interviews_status_check check (status in ('scheduled','in_progress','completed','cancelled'));
create index interviews_scheduled on interviews(scheduled_at);

-- ---------------------------------------------------------------- assessments: review, AI, retakes, templates
alter table attempts add column review_status text not null default 'none' check (review_status in ('none','ai_pending','ai_marked','ai_failed','confirmed'));
alter table attempts add column ai_report jsonb;
alter table attempts add column outcome text check (outcome in ('passed','unsuccessful'));
alter table attempts add column confirmed_by int references users(id) on delete set null;
alter table attempts add column confirmed_at timestamptz;
alter table attempts add column template_id int;
alter table attempts add column vacancy_id int references vacancies(id) on delete set null;
alter table attempts add column retake_of int references attempts(id) on delete set null;
-- The note HR writes when confirming the result (also in the stage history and the audit log).
alter table attempts add column confirm_note text;

-- Tests submitted in the first version, for candidates who have already moved past the assessment or were closed
-- off: that decision was made then, so they don't wait for confirmation again. The latest test of someone who went
-- on to an interview, an offer or the job counts as passed; nothing is guessed for anyone else. Tests of candidates
-- still at "Assessment completed" are left for HR to confirm.
with decided as (
  select a.id, c.stage in ('interview_scheduled','offer_pending','hired')
           and row_number() over (partition by a.candidate_id order by a.submitted_at desc nulls last, a.id desc) = 1 as passed
    from attempts a join candidates c on c.id = a.candidate_id
   where a.status = 'submitted' and c.stage in ('interview_scheduled','offer_pending','hired','rejected','withdrawn'))
update attempts a
   set review_status = 'confirmed',
       outcome = case when d.passed then 'passed' end,
       confirmed_at = coalesce(a.marked_at, a.submitted_at, now()),
       confirm_note = case when d.passed
         then 'Passed before the update: the candidate had already moved on from the assessment.'
         else 'Decided before the update. No outcome was recorded then.' end
  from decided d where a.id = d.id;

alter table questions add column competency text;
alter table questions add column scope text not null default 'role' check (scope in ('general','role'));
alter table questions add column stage text not null default 'assessment';
alter table questions drop constraint if exists questions_type_check;
alter table questions add constraint questions_type_check check (type in ('mcq','multi','numeric','formula','short','long','rank'));

create table assessment_templates (
  id serial primary key,
  title text not null,
  role_id int references job_roles(id) on delete set null,
  vacancy_id int references vacancies(id) on delete set null,
  description text,
  question_ids int[] not null default '{}',
  duration_min int not null default 60,
  status text not null default 'draft' check (status in ('draft','approved','archived')),
  origin text not null default 'manual' check (origin in ('manual','ai')),
  ai_notes text,
  created_by int references users(id) on delete set null,
  approved_by int references users(id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table attempts add constraint attempts_template_fk foreign key (template_id) references assessment_templates(id) on delete set null;

-- recommendation thresholds per role (Strong / Recommended / Consider / Needs further review / Not recommended):
-- only the missing ones are added, so a threshold HR already set (such as "strong") is kept. A pass mark HR changed
-- from the first version's 60% stays the line for "Consider" (and nobody below it is "Recommended").
update job_roles set blueprint = jsonb_set(
  blueprint, '{pass}',
  '{"strong":75,"recommended":65,"consider":55,"review":45}'::jsonb
  || case when jsonb_typeof(blueprint->'pass'->'overall') = 'number' and (blueprint->'pass'->>'overall')::numeric <> 60
       then jsonb_build_object('consider', (blueprint->'pass'->>'overall')::numeric,
                               'recommended', greatest(65, (blueprint->'pass'->>'overall')::numeric))
       else '{}'::jsonb end
  || coalesce(blueprint->'pass', '{}'::jsonb)
);

-- ---------------------------------------------------------------- AI usage and settings
create table ai_usage (
  id bigserial primary key,
  at timestamptz not null default now(),
  feature text not null,
  model text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  ok boolean not null default true,
  error text,
  user_id int references users(id) on delete set null
);
create index ai_usage_at on ai_usage(at desc);
insert into settings (key, value) values ('ai', '{"autoMarkOnSubmit": true, "autoReadCvOnApply": true, "elaraVoice": true}') on conflict do nothing;

-- ---------------------------------------------------------------- contracts with status and versions
create table employment_contracts (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  template_key text,
  title text not null,
  status text not null default 'draft' check (status in ('draft','sent','signed','active','superseded','cancelled')),
  version int not null default 1,
  values_enc text,
  document_id int references documents(id) on delete set null,
  signed_document_id int references documents(id) on delete set null,
  effective_date date,
  notes text,
  supersedes int references employment_contracts(id) on delete set null,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index contracts_employee on employment_contracts(employee_id);

create table contract_events (
  id bigserial primary key,
  contract_id int not null references employment_contracts(id) on delete cascade,
  at timestamptz not null default now(),
  by_user int references users(id) on delete set null,
  action text not null,
  from_status text,
  to_status text,
  changes jsonb,
  note text
);
create index contract_events_contract on contract_events(contract_id, at);

-- ---------------------------------------------------------------- field-level change history (employees, contracts)
create table record_changes (
  id bigserial primary key,
  entity text not null,
  entity_id int not null,
  field text not null,
  old_enc text,
  new_enc text,
  sensitive boolean not null default false,
  by_user int references users(id) on delete set null,
  at timestamptz not null default now()
);
create index record_changes_entity on record_changes(entity, entity_id, at desc);

alter table vacancies add column is_demo boolean not null default false;
alter table vacancies add column advert_approved_at timestamptz;
alter table vacancies add column advert_approved_by int references users(id) on delete set null;
alter table vacancies add column seniority text;
alter table employees add column is_demo boolean not null default false;
