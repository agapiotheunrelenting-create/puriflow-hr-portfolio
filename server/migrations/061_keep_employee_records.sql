-- 061 (the owner, 21 Nov 2026: "Do not permanently erase employment contracts or employee records that must be retained
-- for company/legal records … Treat this as archival, not destructive deletion"). A real employee's file is never
-- deleted: someone who leaves is marked as left, and their file and contracts move to the Former employees archive.
-- Sample data (Remove sample data) is still removed as before.
create or replace function employees_keep() returns trigger language plpgsql as $$
begin
  if not coalesce(old.is_demo, false) then
    raise exception 'An employee''s file is kept for the company''s records. Mark them as left instead.' using errcode = 'P0001';
  end if;
  return old;
end $$;
drop trigger if exists employees_keep on employees;
create trigger employees_keep before delete on employees for each row execute function employees_keep();
