-- Only registered devices: switched on (the owner, 14 November 2026: "There's lack of security"; asked to switch it on
-- now). Built on 4 November and shipped off; the owner's choice of 8 November (after the own addresses) never came, as
-- the addresses were put on hold. Devices that signed in since then are registered and stay in; any other device sees
-- "Sorry, you don't have access." on the owner's doors photo until a one-time code or the emergency code (Render:
-- DEVICE_RESCUE_CODE) is typed after five taps. Candidates' tests, the careers pages and employees' document links stay
-- open. The owner can switch it off again in Settings → Devices.
--
-- Only on a database that already has registered devices (the live one). A fresh database has none when migrations
-- run (tests, a new install), so the lock stays off there, as it shipped.
with switched as (
  insert into settings (key, value)
  select 'device_gate', '{"on": true}'::jsonb
   where exists (select 1 from devices where removed_at is null)
  on conflict (key) do update set value = excluded.value, updated_at = now()
   where (settings.value->>'on') is distinct from 'true'
  returning key
)
insert into audit_log (actor, action, entity, entity_id, detail)
select 'the owner (14 Nov 2026), through migration 055', 'device lock', 'settings', key, '{"from": "off", "to": "on"}'::jsonb
  from switched;
