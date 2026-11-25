-- 063 (the owner, 22 Nov 2026): the employee details link. One link asks an employee for their details (the
-- accountants' Employee Particulars questions), their documents and their signature, and sends it all at once: the
-- documents link (document_requests) with a details part. Sent once; the filled form is filed on the employee.
alter table document_requests add column if not exists details boolean not null default false;
alter table document_requests add column if not exists details_at timestamptz;
alter table document_requests add column if not exists details_document_id int references documents(id) on delete set null;
