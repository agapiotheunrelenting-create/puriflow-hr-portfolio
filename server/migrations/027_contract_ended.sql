-- 027: a contract ends when the employee leaves (audit, 15 Oct 2026): it stays on file, no longer "the contract in
-- force now". Every contract still open (active, signed, sent) ends; if "Has left" is undone, each returns to what it was.
alter table employment_contracts drop constraint if exists employment_contracts_status_check;
alter table employment_contracts add constraint employment_contracts_status_check
  check (status in ('draft','sent','signed','active','superseded','cancelled','ended'));

-- people who had already left: the same, now, with the reason in each contract's history
insert into contract_events (contract_id, action, from_status, to_status, note)
  select c.id, 'status', c.status, 'ended',
         'The employee had already left (' || coalesce(to_char(e.end_date, 'FMDD FMMonth YYYY'), 'date not recorded') || ')'
    from employment_contracts c join employees e on e.id = c.employee_id
   where e.status = 'left' and c.status in ('active','signed','sent');
update employment_contracts c set status = 'ended', updated_at = now()
  from employees e where e.id = c.employee_id and e.status = 'left' and c.status in ('active','signed','sent');
