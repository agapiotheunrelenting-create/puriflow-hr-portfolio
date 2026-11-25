-- Employee knowledge checks (master spec §18): a paper drawn from the approved employee questions for the employee's
-- role, reviewed and edited by management, printed (paper + marking memo), marked by hand, and kept as history.
-- The questions are copied into the check, so later edits to the bank never change a paper that was issued.
create table if not exists knowledge_checks (
  id serial primary key,
  employee_id int not null references employees(id) on delete cascade,
  role_slug text,
  title text not null,
  status text not null default 'draft' check (status in ('draft', 'issued', 'marked', 'void')),
  -- [{ questionId, key, type, topic, competency, prompt, options: [{ text, correct }], modelAnswer, lookFors, marks, sourceType, sourceRef }]
  items jsonb not null default '[]',
  -- one per item: { awarded, note }
  results jsonb,
  score numeric,
  max_score numeric,
  next_due date,
  document_id int references documents(id),
  void_reason text,
  created_by int references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  issued_at timestamptz,
  issued_by int references users(id) on delete set null,
  marked_at timestamptz,
  marked_by int references users(id) on delete set null,
  voided_at timestamptz,
  voided_by int references users(id) on delete set null
);
create index if not exists knowledge_checks_employee on knowledge_checks(employee_id, created_at desc);

-- Once issued the paper doesn't change; once marked the result doesn't change. Either can only be voided, with a reason.
create or replace function knowledge_checks_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'draft' then return old; end if;
    if not exists (select 1 from employees e where e.id = old.employee_id) then return old; end if;
    raise exception 'An issued or marked knowledge check is never deleted: void it with a reason';
  end if;
  if old.status = 'void' then
    raise exception 'A void knowledge check can''t be changed';
  end if;
  if old.status in ('issued', 'marked') and (new.items is distinct from old.items or new.employee_id is distinct from old.employee_id) then
    raise exception 'The questions of an issued knowledge check can''t be changed: void it and start a new one';
  end if;
  if old.status = 'marked' and new.status <> 'void' and (new.results is distinct from old.results or new.score is distinct from old.score
      or new.max_score is distinct from old.max_score or new.status is distinct from old.status or new.document_id is distinct from old.document_id) then
    raise exception 'A marked knowledge check can''t be changed: void it with a reason and mark a new one';
  end if;
  if new.status = 'draft' and old.status <> 'draft' then
    raise exception 'A knowledge check can''t go back to draft';
  end if;
  if new.status = 'void' and coalesce(trim(new.void_reason), '') = '' then
    raise exception 'Give a reason for voiding the knowledge check';
  end if;
  return new;
end $$;
drop trigger if exists knowledge_checks_guard on knowledge_checks;
create trigger knowledge_checks_guard before update or delete on knowledge_checks for each row execute function knowledge_checks_guard();
