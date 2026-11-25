-- 035 (the owner, 21 Oct 2026): 8 calculations per test, more quick checks and written scenarios, and judgement
-- counts most. Only roles still on the earlier defaults move; a role HR changed in Settings keeps its own setup.
-- Tests already sent keep the paper they were given. New numbers: STANDARD_BLUEPRINT and HANDS_ON_BLUEPRINT
-- in shared/assess.ts.
with shape as (
  select id,
         (select jsonb_agg(jsonb_build_array(s->>'section', s->'count', s->'weight', s->'suggestedMin') order by k)
            from jsonb_array_elements(blueprint->'sections') with ordinality e(s, k)) as sections
    from job_roles
   where jsonb_typeof(blueprint->'sections') = 'array'
),
moves(old_sections, new_counts, duration_from, duration_to) as (values
  ('[["quick",15,15,10],["calc",15,25,15],["scenario",10,60,35]]'::jsonb,
   '{"quick":[20,20,13],"calc":[8,15,10],"scenario":[12,65,42]}'::jsonb, 60, 65),
  ('[["quick",25,30,18],["calc",10,30,15],["scenario",5,40,22]]'::jsonb,
   '{"quick":[26,35,19],"calc":[8,20,11],"scenario":[6,45,30]}'::jsonb, 60, 60)
)
update job_roles r
   set blueprint = jsonb_set(
         r.blueprint || case when (r.blueprint->>'durationMin')::numeric = m.duration_from
                             then jsonb_build_object('durationMin', m.duration_to) else '{}'::jsonb end,
         '{sections}',
         (select jsonb_agg(s || jsonb_build_object('count', m.new_counts->(s->>'section')->0,
                                                   'weight', m.new_counts->(s->>'section')->1,
                                                   'suggestedMin', m.new_counts->(s->>'section')->2) order by k)
            from jsonb_array_elements(r.blueprint->'sections') with ordinality e(s, k)))
  from shape, moves m
 where shape.id = r.id and shape.sections = m.old_sections;
