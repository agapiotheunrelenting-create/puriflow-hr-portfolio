-- The Academy's confidentiality undertaking, once signed, is filed as a PDF on the personnel file.
alter table academy_learners add column undertaking_version text;
alter table academy_learners add column undertaking_doc_id int references documents(id) on delete set null;
alter table academy_learners add column undertaking_filed_at timestamptz;
