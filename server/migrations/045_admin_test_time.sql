-- 045 (the owner, 26 Oct 2026): admin candidates weren't finishing the test in 65 minutes and were scoring low; the
-- written scenarios take the longest. The admin roles' tests go to 90 minutes, every section's time scaled up with it
-- (ADMIN_BLUEPRINT in shared/assess.ts). Their saved templates scale by the same ratio, and so do codes sent but not
-- yet started, so the candidates waiting to start get the longer time too. Tests already started or done keep what
-- they had. Only roles still under 90 minutes move, so nothing grows twice.
create temp table admin_roles on commit drop as
  select id, coalesce(nullif((blueprint->>'durationMin')::numeric, 0), 65) as old_min from job_roles
   where slug in ('admin-assistant', 'admin-receptionist', 'senior-administrator', 'retail-sales-administrator')
     and coalesce((blueprint->>'durationMin')::int, 0) < 90;

-- a blueprint's time set to `minutes`, its sections scaled in proportion (whole minutes)
create or replace function pg_temp.longer(bp jsonb, minutes int) returns jsonb language sql as $$
  select bp || jsonb_build_object('durationMin', minutes)
         || case when jsonb_typeof(bp->'sections') = 'array' then jsonb_build_object('sections',
              (select jsonb_agg(s || jsonb_build_object('suggestedMin', round((s->>'suggestedMin')::numeric * minutes / nullif((bp->>'durationMin')::numeric, 0))) order by k)
                 from jsonb_array_elements(bp->'sections') with ordinality e(s, k)))
            else '{}'::jsonb end
$$;
-- a test's minutes grown by the role's ratio, up to the next 5 (at most 240, the most a template allows)
create or replace function pg_temp.scaled(old int, old_min numeric) returns int language sql as $$
  select greatest(old, least(240, (ceil(old * 90.0 / old_min / 5) * 5)::int))
$$;

update assessment_templates t set duration_min = pg_temp.scaled(t.duration_min, r.old_min), updated_at = now()
  from admin_roles r where t.role_id = r.id and t.duration_min < pg_temp.scaled(t.duration_min, r.old_min);

update attempts a set duration_min = pg_temp.scaled(a.duration_min, r.old_min), blueprint = pg_temp.longer(a.blueprint, pg_temp.scaled(a.duration_min, r.old_min))
  from admin_roles r where a.role_id = r.id and a.status = 'issued' and a.started_at is null and a.duration_min < pg_temp.scaled(a.duration_min, r.old_min);

update job_roles j set blueprint = pg_temp.longer(j.blueprint, 90) from admin_roles r where j.id = r.id;
