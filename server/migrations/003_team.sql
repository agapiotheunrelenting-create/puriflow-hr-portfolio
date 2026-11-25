-- Team: employee files, leave, notes & warnings, pay figures, letter templates

create table employees (
  id serial primary key,
  candidate_id int references candidates(id) on delete set null,
  employee_no text unique,
  first_name text not null,
  last_name text not null,
  email text,
  phone text,
  date_of_birth date,
  emergency_contact text,
  address_enc text,
  id_number_enc text,
  tax_number_enc text,
  bank_enc text,
  salary_enc text,
  job_title text,
  department text,
  branch text,
  manager text,
  employment_type text not null default 'Permanent — indefinite duration',
  start_date date,
  probation_months int not null default 2,
  working_hours text,
  weekly_hours text,
  pay_day text not null default 'last working day',
  commission text not null default 'Not applicable',
  duties jsonb not null default '[]',
  status text not null default 'active' check (status in ('active','notice','left')),
  end_date date,
  end_reason text,
  notes text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table leave_records (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  type text not null check (type in ('annual','sick','family','unpaid','maternity','parental','study','other')),
  start_date date not null,
  end_date date not null,
  days numeric(5,1) not null,
  status text not null default 'approved' check (status in ('requested','approved','declined','cancelled')),
  note text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index leave_employee on leave_records(employee_id, start_date);

create table employee_notes (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  kind text not null check (kind in ('note','commendation','performance','verbal_warning','written_warning','final_warning','incident')),
  title text not null,
  body text,
  valid_until date,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index notes_employee on employee_notes(employee_id, created_at desc);

create table pay_records (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  period text not null check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  figures_enc text not null,
  created_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (employee_id, period)
);

create table doc_templates (
  id serial primary key,
  key text not null unique,
  title text not null,
  description text,
  data bytea not null,
  placeholders jsonb not null default '[]',
  origin text not null default 'seed',
  updated_at timestamptz not null default now()
);

alter table job_roles add column duties jsonb not null default '[]';

insert into settings (key, value) values
  ('payroll', '{"uifCeiling": 17712, "uifRate": 0.01, "sdlEnabled": false, "sdlRate": 0.01}'),
  ('company', '{"signatory": "Themba Nxumalo", "signatoryTitle": "Director", "defaultHours": "Mon–Fri 08:00–17:00, Sat 08:00–13:00", "defaultWeeklyHours": "45 hours, excluding meal intervals", "place": "Fourways"}')
on conflict do nothing;
