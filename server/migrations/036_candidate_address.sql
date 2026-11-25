-- A candidate's home address (the owner, 25 Oct 2026: "add a new field where you can input the address of a candidate").
-- Sealed like the employee address it becomes on hire; anonymising an applicant clears it.
alter table candidates add column if not exists address_enc text;
