-- 058 (the owner, 16 Nov 2026, after the review of the documents and signing workflows):
-- * A candidate's documents move to the employee file on hire (asked: "Move them"): one copy. from_candidate keeps
--   where a document came from, so the candidate page still shows their application documents.
-- * A details form asked of a candidate who is hired before it comes back is filed on the employee (employee_id set
--   on hire), as signing links already are (057).
alter table documents add column if not exists from_candidate int references candidates(id) on delete set null;
create index if not exists documents_from_candidate on documents(from_candidate) where from_candidate is not null;
alter table candidate_requests add column if not exists employee_id int references employees(id) on delete cascade;
