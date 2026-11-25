-- Core: people who log in, sessions, audit trail, settings

create table users (
  id serial primary key,
  email text not null unique,
  name text not null,
  role text not null check (role in ('senior_manager','director','hr_manager','finance_manager','interviewer')),
  password_hash text not null,
  must_change_password boolean not null default false,
  active boolean not null default true,
  theme text not null default 'system' check (theme in ('system','light','dark')),
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table sessions (
  token_hash text primary key,
  user_id int not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip text,
  user_agent text
);
create index sessions_user on sessions(user_id);

create table audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id int references users(id) on delete set null,
  actor text,
  action text not null,
  entity text,
  entity_id text,
  detail jsonb,
  ip text
);
create index audit_at on audit_log(at desc);
create index audit_entity on audit_log(entity, entity_id);

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Assess: roles, question bank, candidates, test attempts

create table job_roles (
  id serial primary key,
  slug text not null unique,
  title text not null,
  department text,
  blueprint jsonb not null,
  active boolean not null default true,
  sort int not null default 0
);

create table questions (
  id serial primary key,
  key text not null unique,
  roles text[] not null,
  section text not null check (section in ('quick','calc','scenario')),
  type text not null check (type in ('mcq','multi','numeric','formula','short','long')),
  topic text not null,
  difficulty int not null default 2,
  body jsonb not null,
  status text not null default 'active' check (status in ('active','draft','retired')),
  origin text not null default 'seed',
  content_hash text,
  updated_at timestamptz not null default now(),
  updated_by int references users(id) on delete set null
);
create index questions_roles on questions using gin(roles);

create table candidates (
  id serial primary key,
  first_name text not null,
  last_name text not null,
  email text,
  phone text,
  role_id int references job_roles(id),
  stage text not null default 'applied',
  source text,
  details jsonb not null default '{}',
  id_number_enc text,
  consent_at timestamptz,
  notes text,
  archived boolean not null default false,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table attempts (
  id serial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  role_id int not null references job_roles(id),
  code text not null unique,
  mode text not null check (mode in ('onsite','remote')),
  status text not null default 'issued' check (status in ('issued','in_progress','submitted','expired','cancelled')),
  seed bigint not null,
  duration_min int not null,
  blueprint jsonb not null,
  paper jsonb,
  access_token_hash text,
  expires_at timestamptz,
  started_at timestamptz,
  deadline_at timestamptz,
  submitted_at timestamptz,
  submit_reason text,
  client_info jsonb,
  last_seen_at timestamptz,
  violation_count int not null default 0,
  marking jsonb not null default '{}',
  result jsonb,
  marked_at timestamptz,
  marked_by int references users(id) on delete set null,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index attempts_candidate on attempts(candidate_id);

create table answers (
  attempt_id int not null references attempts(id) on delete cascade,
  qidx int not null,
  response jsonb,
  keystrokes int not null default 0,
  pasted_chars int not null default 0,
  time_spent_ms int not null default 0,
  flagged boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (attempt_id, qidx)
);

create table attempt_events (
  id bigserial primary key,
  attempt_id int not null references attempts(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null,
  severity text not null default 'minor' check (severity in ('info','minor','major')),
  detail jsonb
);
create index attempt_events_attempt on attempt_events(attempt_id, at);

-- Interviews

create table interview_templates (
  id serial primary key,
  role_slug text not null,
  key text not null unique,
  title text not null,
  body jsonb not null,
  content_hash text,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table interviews (
  id serial primary key,
  candidate_id int not null references candidates(id) on delete cascade,
  template_id int not null references interview_templates(id),
  interview_date date,
  interviewers text,
  scores jsonb not null default '{}',
  notes text,
  status text not null default 'in_progress' check (status in ('in_progress','completed')),
  result jsonb,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index interviews_candidate on interviews(candidate_id);

-- Documents (always stored encrypted)

create table documents (
  id serial primary key,
  owner_type text not null check (owner_type in ('candidate','employee','template')),
  owner_id int not null,
  category text not null,
  filename text not null,
  mime text not null,
  size int not null,
  sensitive boolean not null default false,
  data bytea not null,
  extracted jsonb,
  uploaded_by int references users(id) on delete set null,
  uploaded_at timestamptz not null default now()
);
create index documents_owner on documents(owner_type, owner_id);
