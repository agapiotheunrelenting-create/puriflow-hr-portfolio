-- Looking after people once they're hired (the owner, 5 Nov 2026).

-- The onboarding steps HR ticks by hand (the rest the employee file shows by itself).
create table if not exists employee_onboarding (
  employee_id int not null references employees(id) on delete cascade,
  item        text not null,
  done_by     int references users(id) on delete set null,
  done_at     timestamptz not null default now(),
  primary key (employee_id, item)
);

-- A driver's licence, PrDP or work permit runs out: its expiry date, for the reminders.
alter table documents add column if not exists expires_on date;

-- Dated duties with nothing in the app to show they were done (EMP201, EMP501, the Return of Earnings): marked done.
create table if not exists reminders_done (
  key      text primary key,
  done_by  int references users(id) on delete set null,
  done_at  timestamptz not null default now()
);

-- Payslips issued: one per employee per month, filed in the personnel file (and emailed when asked).
create table if not exists payslips (
  employee_id int not null references employees(id) on delete cascade,
  period      text not null check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  document_id int references documents(id) on delete set null,
  issued_at   timestamptz not null default now(),
  issued_by   int references users(id) on delete set null,
  emailed_at  timestamptz,
  emailed_to  text,
  primary key (employee_id, period)
);
