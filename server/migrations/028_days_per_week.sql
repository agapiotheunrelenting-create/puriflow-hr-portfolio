-- 028: days worked a week (audit, 15 Oct 2026). The owner's Contract of Employment gives 21 consecutive days' annual
-- leave, "18 working days for a six-day week", and sick leave of six weeks' working days (BCEA ss 20, 22); family
-- responsibility leave is for people working 4 or more days a week (s 27). Empty means a five-day week, as before.
alter table employees add column if not exists days_per_week smallint check (days_per_week between 1 and 7);
