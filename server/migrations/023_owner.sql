-- The owner's own login (14 Oct 2026): only it changes how protected details are kept. It is the first Senior
-- Manager login, the one made from ADMIN_EMAIL when HR was set up.
alter table users add column if not exists is_owner boolean not null default false;
update users set is_owner = true
 where id = (select min(id) from users where role = 'senior_manager')
   and not exists (select 1 from users where is_owner);
create unique index if not exists users_one_owner on users (is_owner) where is_owner;
