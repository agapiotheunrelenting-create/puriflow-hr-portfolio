-- 067 D21 (the owner, 22 Nov 2026, asked whether to remove them: "remove them"). Candidates hired before 16 Nov 2026
-- were copied to the employee file on hire, so each of their documents is there twice. The candidate's copy of a file
-- that is on the employee file byte for byte goes. The employee file's copy stays, marked as having come from the
-- candidate, so the candidate page still shows it (as for every hire since 058). Whatever pointed at the candidate's
-- copy points at the employee file's first, so no letter, request, signed copy or knowledge check loses its file.
-- A copy that a contract or an HR document points at stays (those never change), and is counted as kept.
-- Each removal is in the audit log; the counts go to the server log.

create temporary table d21_pairs on commit drop as
select distinct on (c.id) c.id as cand_doc, e.id as emp_doc, cand.id as candidate_id, emp.id as employee_id, c.category
  from employees emp
  join candidates cand on cand.id = emp.candidate_id
  join documents c on c.owner_type = 'candidate' and c.owner_id = cand.id
  join documents e on e.owner_type = 'employee' and e.owner_id = emp.id and e.size = c.size and e.data = c.data
 order by c.id, (e.from_candidate is not distinct from cand.id) desc, e.id;

create temporary table d21_kept on commit drop as
select p.* from d21_pairs p
 where exists (select 1 from employment_contracts k where k.document_id = p.cand_doc or k.signed_document_id = p.cand_doc)
    or exists (select 1 from hr_documents h where h.docx_document_id = p.cand_doc or h.pdf_document_id = p.cand_doc);
delete from d21_pairs p using d21_kept k where k.cand_doc = p.cand_doc;

-- everything that pointed at the candidate's copy now points at the employee file's
update generated_letters x set document_id = p.emp_doc from d21_pairs p where x.document_id = p.cand_doc;
update knowledge_checks x set document_id = p.emp_doc from d21_pairs p where x.document_id = p.cand_doc;
update signing_items x set signed_document_id = p.emp_doc from d21_pairs p where x.signed_document_id = p.cand_doc;
update signing_items x set ref_id = p.emp_doc from d21_pairs p where x.kind = 'file' and x.ref_id = p.cand_doc;
update candidate_requests x set document_id = p.emp_doc from d21_pairs p where x.document_id = p.cand_doc;
update company_forms x set document_id = p.emp_doc from d21_pairs p where x.document_id = p.cand_doc;
update details_intake x set payroll_document_id = p.emp_doc from d21_pairs p where x.payroll_document_id = p.cand_doc;
update document_requests x set details_document_id = p.emp_doc from d21_pairs p where x.details_document_id = p.cand_doc;
update payslips x set document_id = p.emp_doc from d21_pairs p where x.document_id = p.cand_doc;
update probation_endings x set payslip_document_id = p.emp_doc from d21_pairs p where x.payslip_document_id = p.cand_doc;
update academy_learners x set undertaking_doc_id = p.emp_doc from d21_pairs p where x.undertaking_doc_id = p.cand_doc;

-- the employee file's copy shows on the candidate page, as a moved one does
update documents d set from_candidate = p.candidate_id from d21_pairs p where d.id = p.emp_doc and d.from_candidate is null;

insert into audit_log (actor, action, entity, entity_id, detail)
select 'system', 'document.deleted', 'candidate', p.candidate_id::text,
       jsonb_build_object('documentId', p.cand_doc, 'keptOnEmployeeFile', p.emp_doc, 'employeeId', p.employee_id, 'category', p.category,
                          'reason', 'D21: a second copy made on hire before 16 Nov 2026; the owner asked to remove them (22 Nov 2026)')
  from d21_pairs p;

delete from documents d using d21_pairs p where d.id = p.cand_doc;

do $$
declare
  removed int := (select count(*) from d21_pairs);
  hires int := (select count(distinct candidate_id) from d21_pairs);
  kept int := (select count(*) from d21_kept);
  left_over int;
begin
  -- what's still twice on a hire after this: should be only the kept ones
  select count(*) into left_over
    from employees emp
    join documents c on c.owner_type = 'candidate' and c.owner_id = emp.candidate_id
   where exists (select 1 from documents e where e.owner_type = 'employee' and e.owner_id = emp.id and e.size = c.size and e.data = c.data);
  raise notice 'D21: removed % candidate-side copies (% hires); kept % (a contract or HR document points at them: %); still twice: %',
    removed, hires, kept, coalesce((select string_agg('candidate ' || candidate_id || ' document ' || cand_doc, ', ') from d21_kept), 'none'), left_over;
end $$;
