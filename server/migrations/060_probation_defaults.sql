-- 060 (the owner, 21 Nov 2026: "Default working hours to Monday–Friday, 09:00–18:00, and Saturday, 09:00–17:00"; the
-- approved One-Week Probation Agreements for Retail Sales Administrator and Driver & General Worker).
-- * The company's usual hours become the owner's, only where they are still the hours this app first shipped with
--   (hours typed in Settings are kept). Employees' own hours are their agreed terms and stay as they are.
-- * The approved Retail agreement replaces the earlier One-Week Probation Agreement's file (its earlier wording stays
--   in the template's history; agreements already made keep theirs). Its pages are laid out differently, so the signing
--   boxes remembered for the earlier file would land in the wrong places: they are forgotten, to be placed afresh.
update settings
   set value = jsonb_set(value, '{defaultHours}', to_jsonb('Monday to Friday: 09:00–18:00; Saturday: 09:00–17:00'::text)), updated_at = now()
 where key = 'company' and coalesce(value->>'defaultHours', 'Mon–Fri 08:00–17:00, Sat 08:00–13:00') = 'Mon–Fri 08:00–17:00, Sat 08:00–13:00';
delete from signing_layouts where key = 'letter:probation-week-agreement';
