-- 010: when interviews were completed or cancelled (and why), for the candidate timeline
-- and the interviews page; lookups the pipeline, duplicates check and dashboard use.

alter table interviews add column if not exists completed_at timestamptz;
alter table interviews add column if not exists cancelled_at timestamptz;
alter table interviews add column if not exists cancel_reason text;
update interviews set completed_at = updated_at where status = 'completed' and completed_at is null;

-- "other" = a message copied to send another way (SMS app, Teams…); logged like the rest
alter table candidate_messages drop constraint if exists candidate_messages_channel_check;
alter table candidate_messages add constraint candidate_messages_channel_check check (channel in ('whatsapp','email','phone','sms','in_person','other'));

create index if not exists stage_history_to_stage on candidate_stage_history(to_stage, at);
create index if not exists candidates_email_lower on candidates(lower(email));
create index if not exists candidates_is_demo on candidates(is_demo) where is_demo;
