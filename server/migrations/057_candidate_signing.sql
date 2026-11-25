-- 057 (the owner, 16 Nov 2026: "if I add a new candidate and I want to send the trial probation quickly … I enter the
-- blank columns, get the link, send, done"): a candidate's letters go out to sign through Puriflow Forms as an
-- employee's do. A link sent to a candidate who is then hired carries on to the employee (employee_id is set on hire),
-- so the signed copy is filed where they are by the time it comes back.
alter table signing_items alter column employee_id drop not null;
alter table signing_items add column if not exists candidate_id int references candidates(id) on delete cascade;
alter table signing_items drop constraint if exists signing_items_owner;
alter table signing_items add constraint signing_items_owner check (employee_id is not null or candidate_id is not null);
create index if not exists signing_items_candidate on signing_items(candidate_id, sent_at desc) where candidate_id is not null;
