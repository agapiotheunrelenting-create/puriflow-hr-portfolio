-- Online interviews (the owner, 15 Oct 2026): held on Zoom, Microsoft Teams or Google Meet, so the invitation says so
-- and carries the meeting link instead of "at our offices… bring your ID". The link stays in location.
alter table interviews add column if not exists mode text not null default 'in_person';
alter table interviews add column if not exists platform text;
alter table interviews drop constraint if exists interviews_mode_check;
alter table interviews add constraint interviews_mode_check check (mode in ('in_person', 'online'));
-- interviews booked before this with a meeting link as their "where"
update interviews set mode = 'online' where location ~* '^https?://';
