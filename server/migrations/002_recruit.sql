-- Recruitment: vacancies, public applications, document reading, retention

create table vacancies (
  id serial primary key,
  role_id int references job_roles(id),
  title text not null,
  slug text not null unique,
  location text,
  employment_type text,
  salary text,
  closing_date date,
  summary text,
  duties text,
  requirements text,
  benefits text,
  screening jsonb not null default '[]',
  adverts jsonb not null default '{}',
  status text not null default 'draft' check (status in ('draft','open','closed')),
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table candidates add column vacancy_id int references vacancies(id) on delete set null;
alter table candidates add column applied_at timestamptz;
alter table candidates add column screening jsonb not null default '[]';
alter table candidates add column keep_on_file boolean not null default false;
alter table candidates add column anonymised_at timestamptz;
create index candidates_vacancy on candidates(vacancy_id);
create index candidates_stage on candidates(stage);

insert into settings (key, value) values ('retention', '{"unsuccessfulMonths": 12}') on conflict do nothing;
