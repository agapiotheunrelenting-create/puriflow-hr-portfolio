-- Academy numbers for HR logins (the owner, 14 Oct 2026): a manager with an HR login gets an Academy number from
-- Settings → Logins without an employee file. A learner is now an employee or a login, never both.
alter table academy_learners add column if not exists id serial;
alter table academy_learners drop constraint if exists academy_learners_pkey;
alter table academy_learners add primary key (id);
alter table academy_learners alter column employee_id drop not null;
alter table academy_learners add constraint academy_learners_employee_key unique (employee_id);
alter table academy_learners add column if not exists user_id int references users(id) on delete cascade;
alter table academy_learners add constraint academy_learners_user_key unique (user_id);
alter table academy_learners add constraint academy_learners_one_person check (num_nonnulls(employee_id, user_id) = 1);
