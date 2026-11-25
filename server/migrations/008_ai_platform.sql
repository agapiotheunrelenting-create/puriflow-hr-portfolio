-- 008: AI platform. CV analysis saved on the candidate, a visible AI-reading status per
-- document (so background reading survives restarts and failures can be retried),
-- advert history and AI-suggested screening questions that wait for HR to accept them.

-- ---------------------------------------------------------------- candidates: AI profile
-- {cv, documentId, vacancyId, generatedAt, model, summary, summaryAt, interviewQuestions, filled}
alter table candidates add column if not exists ai_profile jsonb;

-- ---------------------------------------------------------------- documents: AI reading status
alter table documents add column if not exists extract_status text check (extract_status in ('pending','reading','done','failed','off'));
alter table documents add column if not exists extract_error text;
alter table documents add column if not exists extracted_at timestamptz;
alter table documents add column if not exists extract_started_at timestamptz;
alter table documents add column if not exists extract_attempts int not null default 0;
update documents set extract_status = 'done', extracted_at = uploaded_at where extracted is not null;
-- only ID documents may hold an ID number or date of birth (readings from before this change could have them);
-- on ID documents the server seals them at start-up (sealLegacyReadings in documents.ts), as SQL can't reach DATA_KEY
update documents set extracted = extracted - 'idNumber' - 'dateOfBirth' where extracted is not null and category <> 'id';
create index if not exists documents_extract_queue on documents(uploaded_at) where extract_status in ('pending','reading');

-- ---------------------------------------------------------------- vacancies: adverts and screening
alter table vacancies add column if not exists department text;
alter table vacancies add column if not exists advert_history jsonb not null default '[]';
alter table vacancies add column if not exists screening_suggested jsonb not null default '[]';
