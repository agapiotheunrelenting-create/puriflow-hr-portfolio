-- 053 (the owner, 10 Nov 2026: "Dont know why the app registers the Sars number and salary … yet i did not provide or
-- send that info"): each change to an employee file says where it came from when it wasn't typed on the file itself,
-- so the History shows "from the contract" or "from a document the AI read".
alter table record_changes add column if not exists source text;
