-- 062 (the owner, 22 Nov 2026: "End Probation Early" works out the pay from the hours actually worked).
-- * The national minimum wage by the date it came into force (National Minimum Wage Act), and the income tax threshold
--   by tax year: dated, so a past period uses the rate of its day; HR adds a new rate in Settings when it is gazetted.
--   2026: R30.23 an hour from 1 March 2026 (Government Gazette 54075); 2026/27 threshold R99 000 (Budget 2026).
-- * Each early ending: what HR entered (attendance, notice, other lines) and what it came to, kept with the employee
--   (sealed: it holds pay), as a draft until confirmed.
insert into settings (key, value) values
  ('minimum_wages', '[{"from": "2024-03-01", "hourly": 27.58}, {"from": "2025-03-01", "hourly": 28.79}, {"from": "2026-03-01", "hourly": 30.23}]'),
  ('tax_thresholds', '[{"from": "2025-03-01", "under65": 95750, "from65": 148217, "from75": 165689}, {"from": "2026-03-01", "under65": 99000, "from65": 153250, "from75": 171300}]')
on conflict (key) do nothing;

create table if not exists probation_endings (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'confirmed')),
  last_day date,
  values_enc text not null,
  created_by int references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  confirmed_by int references users(id) on delete set null,
  confirmed_at timestamptz,
  period text,
  payslip_document_id int references documents(id) on delete set null
);
-- one draft at a time per person; confirmed ones are kept
create unique index if not exists probation_endings_draft on probation_endings(employee_id) where status = 'draft';
